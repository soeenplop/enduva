// Runs a versioned prompt for a user through the egress gate (task 1.8): resolves the feature's model from the
// registry, sends the rendered prompt and validates the structured output. Invalid output (also output the call's own
// check rejects, `accept`) is retried once, then `AiOutputInvalid` is thrown (02-architecture → AI architecture →
// Structured outputs). A prompt with an image (a meal photo) is sent once only: its invalid output is not retried, so
// the image never goes out twice. A run that sent anything is recorded in `app.ai_usage` in the same transaction, with
// the known usage of every attempt, also when it fails (invalid output twice, a transport error or a timeout after the
// request may have reached the provider).
import type { Database, Transaction } from '@enduva/db';
import { generateText, type LanguageModel, type LanguageModelUsage, NoObjectGeneratedError, Output } from 'ai';
import { sql } from 'drizzle-orm';
import type * as z from 'zod';

import { withAiEgress } from './egress.js';
import { AI_FEATURES, type AiFeature } from './features.js';
import type { ModelRegistry } from './models.js';
import { recordUsage } from './usage.js';
import { type AiLocale, type Prompt, promptRef, type RenderedPrompt } from './prompts/prompt.js';

/** Longest one provider call may take. */
export const AI_CALL_TIMEOUT_MS = 60_000;
/** Longest the egress transaction (and with it the consent lock) may be held: two attempts plus a margin. */
const AI_EGRESS_TX_TIMEOUT_MS = 2 * AI_CALL_TIMEOUT_MS + 30_000;

/** Runs `fn` (the provider call) in a transaction for the user only while the egress gate allows it (egress.ts). */
export type AiEgress = <T>(
  userId: string,
  feature: AiFeature,
  fn: (tx: Transaction) => Promise<T>,
) => Promise<T | undefined>;

export interface AiDeps {
  readonly db: Database;
  /** `undefined` when AI is not configured: every call is `unavailable`. */
  readonly models: ModelRegistry | undefined;
  /** How the call egresses; default: a worker transaction (`withAiEgress`). A request passes its own user's. */
  readonly egress?: AiEgress;
}

/**
 * One run's call. Its input is given, or loaded in the egress transaction once the gate has allowed the call
 * (`loadInput`): for data whose inclusion depends on a further consent, which is then checked (and locked, see
 * egress.ts) in the same transaction as the call, so a withdrawal can't slip in between the check and the call.
 * A loader may return undefined to skip the call if its source is no longer available.
 */
export type AiCall<Input, Output = unknown> = {
  readonly userId: string;
  readonly locale: AiLocale;
  /**
   * A check beyond the output schema (e.g. a generated plan's validation): an output it rejects counts as invalid, so
   * it is retried once like malformed output and then fails with `AiOutputInvalid`.
   */
  readonly accept?: ((output: Output) => boolean) | undefined;
} & ({ readonly input: Input } | { readonly loadInput: (tx: Transaction) => Promise<Input | undefined> });

export type AiOutcome<Output> =
  | {
      readonly status: 'done';
      readonly output: Output;
      /** `<id>@<version>` of the prompt. */
      readonly prompt: string;
      readonly modelId: string;
      /** Both attempts, if the first one's output was invalid. */
      readonly usage: { readonly inputTokens: number; readonly outputTokens: number };
    }
  /** The gate or input loader refused the call: nothing was sent. */
  | { readonly status: 'refused' }
  /** AI is not configured: nothing was sent. */
  | { readonly status: 'unavailable' };

/** The model's output failed validation twice. Carries no output: it may echo user data. */
export class AiOutputInvalid extends Error {
  override readonly name = 'AiOutputInvalid';

  constructor() {
    super('AI output failed validation twice');
  }
}

export async function runPrompt<Input, Output>(
  deps: AiDeps,
  prompt: Prompt<Input, Output>,
  call: AiCall<Input, Output>,
): Promise<AiOutcome<Output>> {
  if (deps.models === undefined) return { status: 'unavailable' };
  const model = deps.models[AI_FEATURES[prompt.feature].model];
  const egress: AiEgress = deps.egress ?? ((userId, feature, fn) => withAiEgress(deps.db, userId, feature, fn));
  const result = await egress(call.userId, prompt.feature, async (tx) => {
    await tx.execute(sql`select set_config('transaction_timeout', ${`${AI_EGRESS_TX_TIMEOUT_MS}ms`}, true)`);
    const input = 'input' in call ? call.input : await call.loadInput(tx);
    if (input === undefined) return undefined;
    const messages = prompt.render(input, call.locale);
    const attempts: Attempts = { sent: 0, inputTokens: 0, outputTokens: 0 };
    const record = (modelId: string) =>
      recordUsage(tx, {
        feature: prompt.feature,
        prompt: promptRef(prompt),
        modelId,
        inputTokens: attempts.inputTokens,
        outputTokens: attempts.outputTokens,
      });
    try {
      const generated = await generate(model, messages, prompt.output, attempts, call.accept);
      await record(generated.modelId);
      return { ok: true as const, generated };
    } catch (error) {
      if (attempts.sent === 0) throw error;
      // Charged all the same; the failure leaves the transaction after the record has committed.
      await record(typeof model === 'string' ? model : model.modelId);
      return { ok: false as const, error };
    }
  });
  if (result === undefined) return { status: 'refused' };
  if (!result.ok) throw result.error;
  const { generated } = result;
  return { status: 'done', prompt: promptRef(prompt), ...generated };
}

/** What a run has sent so far, and the usage the provider reported for it. */
interface Attempts {
  sent: number;
  inputTokens: number;
  outputTokens: number;
}

async function generate<Output>(
  model: LanguageModel,
  messages: RenderedPrompt,
  schema: z.ZodType<Output>,
  attempts: Attempts,
  accept: ((output: Output) => boolean) | undefined,
) {
  const add = (used: LanguageModelUsage | undefined) => {
    attempts.inputTokens += used?.inputTokens ?? 0;
    attempts.outputTokens += used?.outputTokens ?? 0;
  };
  for (let attempt = 1; ; attempt++) {
    try {
      attempts.sent++;
      const result = await generateText({
        model,
        system: messages.system,
        ...(messages.image === undefined
          ? { prompt: messages.prompt }
          : {
              messages: [
                {
                  role: 'user' as const,
                  content: [
                    { type: 'text' as const, text: messages.prompt },
                    { type: 'file' as const, mediaType: messages.image.mediaType, data: messages.image.data },
                  ],
                },
              ],
            }),
        output: Output.object({ schema }),
        abortSignal: AbortSignal.timeout(AI_CALL_TIMEOUT_MS),
        // At most two sends per run: the structured-output retry below, no transport retries on top.
        maxRetries: 0,
        // No provider-side retention of the request or response (02-architecture → AI architecture).
        providerOptions: { openai: { store: false } },
      });
      add(result.usage);
      if (accept !== undefined && !accept(result.output)) {
        if (attempt === 2 || messages.image !== undefined) throw new AiOutputInvalid();
        continue;
      }
      return {
        output: result.output,
        modelId: result.response.modelId,
        usage: { inputTokens: attempts.inputTokens, outputTokens: attempts.outputTokens },
      };
    } catch (error) {
      if (!NoObjectGeneratedError.isInstance(error)) throw error;
      add(error.usage);
      if (attempt === 2 || messages.image !== undefined) throw new AiOutputInvalid();
    }
  }
}
