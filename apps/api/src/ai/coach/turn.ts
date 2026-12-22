// One turn of the coach chat (#86, ADR-0011): the user's message, the model's tool loop and the reply.
// Checks run in a short transaction first; the turn then runs in one egress transaction
// of the request's user, which takes the quota lock, re-checks quota, account and consents, holds them until it ends
// and reads the history under them (deleting the history waits for the lock). Without the AI nutrition consent the
// history leaves out the turns that ran with it. Inside the transaction, a savepoint holds everything the turn saves
// (both messages, the tools' writes and their changes): a turn that fails rolls back all of it, and only the usage of
// the model calls it made is kept, one `ai_usage` row per call. Each tool call runs in a nested savepoint, so a
// refused call leaves no trace. An unexpected tool error stops the loop before the next model call and fails the turn:
// the model only ever sees `tool_failed`, never the error.
import type { Report } from './stream.js';
import type { CoachReply } from '@enduva/contracts';
import type { Database, Transaction, VerifiedClaims } from '@enduva/db';
import { generateText, streamText, isStepCount, type ModelMessage, tool, type ToolSet } from 'ai';
import { sql } from 'drizzle-orm';

import { assertHealthDataConsent, hasActiveConsent } from '../../consent/consent.js';
import { withRequestUser } from '../../db/request-transaction.js';
import type { Storage } from '../../storage/storage.js';
import { ProblemException } from '../../problem/problem.js';
import { aiEgressAllowed, assertAiSwitchedOn } from '../egress.js';
import { AI_FEATURES, type AiConsentPurpose } from '../features.js';
import type { ModelRegistry } from '../models.js';
import { coachChatPromptRef, coachChatSystem } from '../prompts/coach-chat.js';
import type { AiLocale } from '../prompts/prompt.js';
import { aiCallsLeft, lockAiQuota, recordUsage, reserveAiCalls, withinQuota } from '../usage.js';
import { storeChanges } from './changes.js';
import { ACTIVITY_TOOLS } from './activity-tools.js';
import { ENDURANCE_TOOLS } from './endurance-tools.js';
import { NUTRITION_TOOLS } from './nutrition-tools.js';
import { OVERVIEW_TOOLS } from './overview-tools.js';
import { PLAN_TOOLS } from './plan-tools.js';
import { PLAN_WRITE_TOOLS } from './plan-write-tools.js';
import { ROUTINE_TOOLS } from './routine-tools.js';
import { STRENGTH_TOOLS } from './strength-tools.js';
import { describeCard, insertMessage, messageOf, threadMessages } from './thread.js';
import { type CoachChange, type CoachTool, ToolInputError } from './tool.js';
import { WORKOUT_TOOLS } from './workout-tools.js';

/** Every tool, of every phase. A phase adds its tools here. */
export const COACH_TOOLS: readonly CoachTool[] = [
  ...OVERVIEW_TOOLS,
  ...ENDURANCE_TOOLS,
  ...ACTIVITY_TOOLS,
  ...STRENGTH_TOOLS,
  ...WORKOUT_TOOLS,
  ...ROUTINE_TOOLS,
  ...PLAN_TOOLS,
  ...PLAN_WRITE_TOOLS,
  ...NUTRITION_TOOLS,
];

/**
 * Most model calls in a turn; the last one may only answer, not call tools. Enough to look up (overview and lists
 * together), look closer, search foods, write and correct a write. Each call counts against the daily quota and all of
 * them share `COACH_TURN_TIMEOUT_MS`, so the prompt asks for independent lookups in one step instead of more steps.
 */
export const COACH_MAX_STEPS = 6;
/** Earlier messages the model sees. */
const HISTORY_MESSAGES = 20;
/**
 * Most tool calls in a turn; later ones are refused, so one answer with many calls can't run away. Enough to look up
 * the user's state and still search every food of a recipe.
 */
export const COACH_MAX_TOOL_CALLS = 16;
/** Longest a turn's model calls may take together. */
export const COACH_TURN_TIMEOUT_MS = 120_000;
/** Longest a reply is stored. */
const REPLY_MAX_LENGTH = 8000;

export interface CoachDeps {
  readonly report?: Report;
  readonly signal?: AbortSignal;
  readonly db: Database;
  readonly models: ModelRegistry;
  readonly quota: number;
  /** For the zones and drift of an activity; without it they are left out. */
  readonly storage: Storage | undefined;
}

interface Call {
  modelId: string;
  inputTokens: number;
  outputTokens: number;
}

export async function runCoachTurn(deps: CoachDeps, claims: VerifiedClaims, text: string): Promise<CoachReply> {
  const scope = await withRequestUser(deps.db, claims, async (tx) => {
    await assertAiSwitchedOn(tx);
    await assertHealthDataConsent(tx);
    if (!(await hasActiveConsent(tx, AI_FEATURES.coach_chat.purpose)))
      throw new ProblemException('ai_consent_required');
    if (!(await withinQuota(tx, deps.quota))) throw new ProblemException('ai_quota_exceeded');
    const { rows } = await tx.execute<{ locale: AiLocale; today: string; weekday: string; timeZone: string }>(
      sql`select p.locale, p.time_zone as "timeZone", d.today::text as today, trim(to_char(d.today, 'Day')) as weekday
          from app.profiles p cross join lateral (select (now() at time zone p.time_zone)::date as today) d
          where p.user_id = app.current_user_id()`,
    );
    return (
      rows[0] ?? { locale: 'en' as const, today: new Date().toISOString().slice(0, 10), weekday: '', timeZone: 'UTC' }
    );
  });

  const calls: Call[] = [];
  const outcome = await withRequestUser(deps.db, claims, async (tx) => {
    await tx.execute(sql`select set_config('transaction_timeout', ${`${COACH_TURN_TIMEOUT_MS + 30_000}ms`}, true)`);
    // The quota lock comes before the gate's account and consent locks (it never waits on them).
    await lockAiQuota(tx);
    const left = await aiCallsLeft(tx, deps.quota);
    if (left <= 0) throw new ProblemException('ai_quota_exceeded');
    await assertAiSwitchedOn(tx);
    if (!(await aiEgressAllowed(tx, 'coach_chat'))) throw new ProblemException('ai_consent_required');
    // Held (`for share`) until the turn ends, like the egress gate's consents: a withdrawal waits for the turn.
    const consents = new Set<AiConsentPurpose>([AI_FEATURES.coach_chat.purpose]);
    if (await hasActiveConsent(tx, 'ai_nutrition')) consents.add('ai_nutrition');
    const tools = COACH_TOOLS.filter((t) => t.consent === undefined || consents.has(t.consent));
    const nutrition = consents.has('ai_nutrition');
    const history = historyOf(await threadMessages(tx, HISTORY_MESSAGES, { nutrition }));
    const steps = Math.min(COACH_MAX_STEPS, left);
    // The turn's calls are only recorded at its end; an analysis it queues meanwhile leaves room for them.
    deps.signal?.throwIfAborted();
    deps.report?.({ kind: 'ready' });
    await reserveAiCalls(tx, steps);
    try {
      const reply = await tx.transaction((turn) =>
        converse(turn, deps, { ...scope, history, text, tools, nutrition, steps }, calls),
      );
      for (const call of calls) await record(tx, call);
      return { ok: true as const, reply };
    } catch (error) {
      if (calls.length === 0) throw error;
      // Charged all the same; the error leaves the transaction after the usage has committed.
      for (const call of calls) await record(tx, call);
      return { ok: false as const, error };
    }
  });
  if (!outcome.ok) throw outcome.error;
  return outcome.reply;
}

const record = (tx: Transaction, call: Call) =>
  recordUsage(tx, { feature: 'coach_chat', prompt: coachChatPromptRef, ...call });

/** The earlier messages as the model sees them: text, and for the coach's a line per change it made. */
function historyOf(messages: Awaited<ReturnType<typeof threadMessages>>): ModelMessage[] {
  return messages.map((m) =>
    m.role === 'user'
      ? { role: 'user' as const, content: m.text }
      : {
          role: 'assistant' as const,
          content: [m.text, ...m.cards.map((card) => `[${describeCard(card)}]`)].filter((s) => s !== '').join('\n'),
        },
  );
}

async function converse(
  tx: Transaction,
  deps: CoachDeps,
  turn: {
    locale: AiLocale;
    today: string;
    weekday: string;
    timeZone: string;
    history: ModelMessage[];
    text: string;
    tools: readonly CoachTool[];
    nutrition: boolean;
    steps: number;
  },
  calls: Call[],
): Promise<CoachReply> {
  const message = await insertMessage(tx, { role: 'user', text: turn.text, nutrition: turn.nutrition });
  const changes: (CoachChange & { tool: string })[] = [];
  const log: { name: string; ok: boolean }[] = [];
  // The first unexpected tool error: the loop stops after its step and the turn fails with it.
  let failure: { error: unknown } | undefined;
  const context = {
    today: turn.today,
    timeZone: turn.timeZone,
    quota: deps.quota,
    locale: turn.locale,
    storage: deps.storage,
    nutrition: turn.nutrition,
  };

  // The SDK can stop reading before an execute callback settles. Drain it inside the savepoint.
  const active = new Set<Promise<unknown>>();
  let closed = false;
  const signal = AbortSignal.any([AbortSignal.timeout(COACH_TURN_TIMEOUT_MS), ...(deps.signal ? [deps.signal] : [])]);
  function guarded<T>(execute: (input: unknown) => Promise<T>) {
    return async (input: unknown) => {
      if (closed || signal.aborted) return { error: 'tool_failed' };
      const pending = execute(input);
      active.add(pending);
      try {
        return await pending;
      } finally {
        active.delete(pending);
      }
    };
  }
  const tools: ToolSet = Object.fromEntries(
    turn.tools.map((coachTool) => [
      coachTool.name,
      tool({
        description: coachTool.description,
        inputSchema: coachTool.input,
        execute: guarded(async (input: unknown) => {
          if (failure !== undefined) return { error: 'tool_failed' };
          if (log.length >= COACH_MAX_TOOL_CALLS) return { error: 'too_many_tool_calls' };
          try {
            deps.report?.({ kind: 'tool' });
            const { result, made } = await tx.transaction(async (call) => {
              const made: CoachChange[] = [];
              const result = await coachTool.run(
                { ...context, modelId: calls.at(-1)!.modelId, tx: call, change: (c) => made.push(c) },
                input,
              );
              return { result, made };
            });
            changes.push(...made.map((change) => ({ ...change, tool: coachTool.name })));
            log.push({ name: coachTool.name, ok: true });
            return result;
          } catch (error) {
            log.push({ name: coachTool.name, ok: false });
            if (error instanceof ToolInputError) return { error: error.message };
            if (error instanceof ProblemException) return { error: error.code };
            // The SDK would hand a thrown error to the model and carry on; keep it here and stop instead.
            failure = { error };
            return { error: 'tool_failed' };
          }
        }),
      }),
    ]),
  );

  const options = {
    model: deps.models[AI_FEATURES.coach_chat.model],
    system: coachChatSystem({
      locale: turn.locale,
      today: turn.today,
      weekday: turn.weekday,
      nutrition: turn.nutrition,
    }),
    messages: [...turn.history, { role: 'user', content: turn.text }],
    tools,
    stopWhen: [isStepCount(turn.steps), () => failure !== undefined],
    // The last call may only answer, so the turn ends with text even when it runs out of steps.
    prepareStep: ({ stepNumber }) => (stepNumber >= turn.steps - 1 ? { toolChoice: 'none' } : {}),
    // Tools share the turn's transaction: one at a time.
    toolCallConcurrency: 1,
    abortSignal: signal,
    maxRetries: 0,
    // No provider-side retention of the request or response (02-architecture → AI architecture).
    providerOptions: { openai: { store: false } },
    onLanguageModelCallStart: (event) => {
      calls.push({ modelId: event.modelId, inputTokens: 0, outputTokens: 0 });
    },
    onLanguageModelCallEnd: (event) => {
      const call = calls.at(-1)!;
      call.inputTokens = event.usage.inputTokens ?? 0;
      call.outputTokens = event.usage.outputTokens ?? 0;
    },
  } satisfies Parameters<typeof generateText>[0];
  async function generate() {
    try {
      if (!deps.report) return await generateText(options);
      const stream = streamText({ ...options, onError: () => {} });
      let remaining = REPLY_MAX_LENGTH;
      for await (const part of stream.fullStream) {
        if (part.type === 'finish-step' && part.finishReason !== 'stop' && part.finishReason !== 'tool-calls')
          throw new Error('Incomplete coach step');
        if (part.type === 'error') throw part.error;
        if (part.type === 'abort') throw new Error('Coach turn aborted');
        if (part.type === 'start-step') {
          remaining = REPLY_MAX_LENGTH;
          deps.report?.({ kind: 'reset' });
        }
        if (part.type === 'text-delta' && remaining > 0) {
          const delta = part.text.slice(0, remaining);
          remaining -= delta.length;
          deps.report?.({ kind: 'text', delta });
        }
      }
      options.abortSignal.throwIfAborted();
      if ((await stream.finishReason) !== 'stop') throw new Error('Incomplete coach response');
      return { text: await stream.text, response: await stream.response };
    } finally {
      closed = true;
      await Promise.allSettled(active);
    }
  }
  const result = await generate();
  signal.throwIfAborted();

  if (failure !== undefined) throw failure.error;

  const reply = await insertMessage(tx, {
    role: 'assistant',
    nutrition: turn.nutrition,
    text: result.text.trim().slice(0, REPLY_MAX_LENGTH),
    tools: log,
    prompt: coachChatPromptRef,
    modelId: result.response.modelId,
  });
  const cards = await storeChanges(tx, reply.id, changes);
  return { message: messageOf(message, []), reply: messageOf(reply, cards) };
}
