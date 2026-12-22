// AI usage and quotas (02-architecture → Cost control): every provider call that was sent is recorded in
// `app.ai_usage`; a user's calls in any 24 hours are limited by `AI_DAILY_QUOTA` (P20), or by the quota an admin set
// for them (`app.ai_quota_overrides`, ADR-0012). Tiers come with entitlements.
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import type { AiFeature } from './features.js';
import { RECOGNITION_SUBMIT_DEADLINE_MINUTES } from './nutrition/upload-token.js';

export interface AiUsageRecord {
  readonly feature: AiFeature;
  readonly prompt: string;
  readonly modelId: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

/** Records a call of the transaction's user. */
export async function recordUsage(tx: Transaction, usage: AiUsageRecord): Promise<void> {
  await tx.execute(
    sql`insert into app.ai_usage (user_id, feature, prompt, model_id, input_tokens, output_tokens)
        values (app.current_user_id(), ${usage.feature}, ${usage.prompt}, ${usage.modelId}, ${usage.inputTokens},
                ${usage.outputTokens})`,
  );
}

/**
 * Whether the transaction's user may queue one more call: their calls of the last 24 hours plus the activity, workout
 * and overall analyses and food recognitions still queued (or a recent one still awaiting its photo) stay below their
 * quota: the admin's override if there is one, else `quota` (the default, `AI_DAILY_QUOTA`). `slack` extra calls are
 * allowed on top (a worker retry, whose own queued row is counted).
 */
export async function withinQuota(tx: Transaction, quota: number, slack = 0): Promise<boolean> {
  return (await aiCallsLeft(tx, quota, slack)) > 0;
}

/**
 * How many more calls the transaction's user may make now (`withinQuota`'s count); 0 or less: none. Calls reserved in
 * the transaction but not recorded yet (`reserveAiCalls`) count as made.
 */
export async function aiCallsLeft(tx: Transaction, quota: number, slack = 0): Promise<number> {
  const { rows } = await tx.execute<{ quota: number; used: number }>(
    sql`select coalesce((select daily_quota from app.ai_quota_overrides where user_id = app.current_user_id()),
                        ${quota}::int) as quota,
               coalesce(nullif(current_setting(${RESERVED_SETTING}, true), ''), '0')::int
             + (select count(*) from app.ai_usage
                where user_id = app.current_user_id() and created_at > now() - interval '24 hours')
             + (select count(*) from app.activity_analyses
                where user_id = app.current_user_id() and status = 'pending')
             + (select count(*) from app.workout_analyses
                where user_id = app.current_user_id() and status = 'pending')
             + (select count(*) from app.overall_analyses
                where user_id = app.current_user_id() and status = 'pending')
             + (select count(*) from app.ai_recognitions
                where user_id = app.current_user_id() and (status = 'pending'
                  or status = 'awaiting_upload'
                    and created_at > now() - make_interval(mins => ${RECOGNITION_SUBMIT_DEADLINE_MINUTES}))) as used`,
  );
  return Number(rows[0]!.quota) + slack - Number(rows[0]!.used);
}

const RESERVED_SETTING = 'enduva.ai_reserved_calls';

/**
 * Counts `calls` as made for the rest of the transaction, before they are recorded: a coach turn records its model
 * calls only at its end, so an analysis it queues meanwhile leaves room for them.
 */
export async function reserveAiCalls(tx: Transaction, calls: number): Promise<void> {
  await tx.execute(sql`select set_config(${RESERVED_SETTING}, ${String(calls)}, true)`);
}

/**
 * Serializes the AI quota admission of the transaction's user until the transaction ends: a run that checks the quota
 * after this lock and records its usage in the same transaction can't be overtaken by a concurrent run of the user.
 */
export async function lockAiQuota(tx: Transaction): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(${quotaLockKey})`);
}

/**
 * `lockAiQuota` without waiting: `false` while another transaction holds the lock, i.e. a routine generation of the
 * user is calling the model (which can take minutes). Queueing an analysis takes this one, so neither a sync push nor
 * a regenerate request waits on a model call.
 */
export async function tryLockAiQuota(tx: Transaction): Promise<boolean> {
  const { rows } = await tx.execute<{ locked: boolean }>(
    sql`select pg_try_advisory_xact_lock(${quotaLockKey}) as locked`,
  );
  return rows[0]!.locked;
}

const quotaLockKey = sql`hashtextextended('ai_quota:' || app.current_user_id()::text, 0)`;

/**
 * A worker job's `beforeRetry` (run.ts): whether its retry still fits the quota. The job's own queued row (pending
 * while it runs) and its first call's usage row both count in `withinQuota`, so the retry fits while at most `quota`
 * are counted. Never waits for the quota lock: while a synchronous generation holds it, the retry is skipped.
 */
export function workerRetryWithinQuota(quota: number): (tx: Transaction) => Promise<boolean> {
  return async (tx) => (await tryLockAiQuota(tx)) && (await withinQuota(tx, quota, 1));
}
