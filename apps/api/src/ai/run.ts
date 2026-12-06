// Runs a versioned prompt for a user through the egress gate (task 1.8): resolves the feature's model from the
// registry, sends the rendered prompt and validates the structured output. Invalid output is retried once, then
// `AiOutputInvalid` is thrown (02-architecture → AI architecture → Structured outputs). A call that returns is recorded
// in `app.ai_usage` in the same transaction.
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

export interface AiCall<Input> {
  readonly userId: string;
  readonly input: Input;
  readonly locale: AiLocale;
}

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
  /** The gate refused (account inactive or a consent missing): nothing was sent. */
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
  call: AiCall<Input>,
): Promise<AiOutcome<Output>> {
  if (deps.models === undefined) return { status: 'unavailable' };
  const model = deps.models[AI_FEATURES[prompt.feature].model];
  const messages = prompt.render(call.input, call.locale);
  const egress: AiEgress = deps.egress ?? ((userId, feature, fn) => withAiEgress(deps.db, userId, feature, fn));
  const result = await egress(call.userId, prompt.feature, async (tx) => {
    await tx.execute(sql`select set_config('transaction_timeout', ${`${AI_EGRESS_TX_TIMEOUT_MS}ms`}, true)`);
    const generated = await generate(model, messages, prompt.output);
    await recordUsage(tx, {
      feature: prompt.feature,
      prompt: promptRef(prompt),
      modelId: generated.modelId,
      ...generated.usage,
    });
    return generated;
  });
  if (result === undefined) return { status: 'refused' };
  return { status: 'done', prompt: promptRef(prompt), ...result };
}

async function generate<Output>(model: LanguageModel, messages: RenderedPrompt, schema: z.ZodType<Output>) {
  const usage = { inputTokens: 0, outputTokens: 0 };
  const add = (used: LanguageModelUsage | undefined) => {
    usage.inputTokens += used?.inputTokens ?? 0;
    usage.outputTokens += used?.outputTokens ?? 0;
  };
  for (let attempt = 1; ; attempt++) {
    try {
      const result = await generateText({
        model,
        system: messages.system,
        prompt: messages.prompt,
        output: Output.object({ schema }),
        abortSignal: AbortSignal.timeout(AI_CALL_TIMEOUT_MS),
        // At most two sends per run: the structured-output retry below, no transport retries on top.
        maxRetries: 0,
        // No provider-side retention of the request or response (02-architecture → AI architecture).
        providerOptions: { openai: { store: false } },
      });
      add(result.usage);
      return { output: result.output, modelId: result.response.modelId, usage };
    } catch (error) {
      if (!NoObjectGeneratedError.isInstance(error)) throw error;
      add(error.usage);
      if (attempt === 2) throw new AiOutputInvalid();
    }
  }
}
