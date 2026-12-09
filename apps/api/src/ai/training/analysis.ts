// The post-activity AI analysis (task 1.9). `app.activity_analyses` is both its state and its queue: a request
// (ingest or regenerate) sets the activity's row `pending`, and the worker's `analysePending` works the pending rows
// through the egress gate (`runPrompt`), which re-checks the account and both consents right before the call. A job
// the gate refuses, or one whose activity is gone, is dropped: its row is removed.
import { type Transaction, withWorkerScanTx, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { hasActiveConsent } from '../../consent/consent.js';
import type { Storage } from '../../storage/storage.js';
import { bodyContext } from '../context/body.js';
import { comparableSessions, personalRecords, weeklyHistory } from '../context/history.js';
import { medicationContext } from '../context/medication.js';
import { nutritionContext } from '../context/nutrition.js';
import {
  SESSION_COLUMNS,
  SESSION_JOINS,
  type SessionContext,
  sessionContext,
  type StoredSession,
  streamFacts,
} from '../context/session.js';
import { recentStrength } from '../context/strength.js';
import { trainingLoadContext } from '../context/training-load.js';
import { aiEgressAllowed } from '../egress.js';
import { AI_FEATURES } from '../features.js';
import { type AnalysisInput, activityAnalysisPrompt, analysisInput } from '../prompts/activity-analysis.js';
import { type AiDeps, runPrompt } from '../run.js';
import { tryLockAiQuota, withinQuota } from '../usage.js';

/** Activities that started at most this long ago are analysed on ingest; older ones (a history import) on request. */
export const ANALYSE_ON_INGEST_DAYS = 3;
/** Jobs per worker run; the rest wait for the next. */
const JOBS_PER_RUN = 10;

/** Whether the transaction's user has both consents the analysis's egress needs. */
export async function analysisConsented(tx: Transaction): Promise<boolean> {
  return (
    (await hasActiveConsent(tx, 'health_data')) && (await hasActiveConsent(tx, AI_FEATURES.activity_analysis.purpose))
  );
}

/** Sets the activity's analysis `pending` (a new request), unless it already is. */
export async function queueAnalysis(tx: Transaction, activityId: string): Promise<void> {
  await tx.execute(
    sql`insert into app.activity_analyses as x (activity_id, user_id, status)
        values (${activityId}, app.current_user_id(), 'pending')
        on conflict (activity_id) do update
          set status = 'pending', text = null, prompt = null, model_id = null, locale = null,
              requested_at = clock_timestamp(), completed_at = null
          where x.status <> 'pending'`,
  );
}

/**
 * On ingest (the sync push's `afterApply` of a new activity): queues the analysis of a recent activity if the user
 * has both consents and quota left, checked under the user's quota lock. Otherwise, or while a routine generation of
 * the user holds that lock, nothing is queued; the user can still request it.
 */
export async function queueAnalysisOnIngest(tx: Transaction, activityId: string, quota: number): Promise<void> {
  const { rows } = await tx.execute(
    sql`select from app.activities where id = ${activityId} and deleted_at is null
          and started_at > now() - make_interval(days => ${ANALYSE_ON_INGEST_DAYS})`,
  );
  if (rows.length === 0 || !(await analysisConsented(tx))) return;
  if (!(await tryLockAiQuota(tx)) || !(await withinQuota(tx, quota))) return;
  await queueAnalysis(tx, activityId);
}

/** What the analysis's egress needs besides `AiDeps`: Storage for the activity's stream (zones, drift), if configured. */
export interface AnalysisDeps extends AiDeps {
  readonly storage?: Storage | undefined;
}

/** The analysed activity: its session block (built before the egress) and what the other blocks are scoped by. */
export interface AnalysedActivity {
  readonly session: SessionContext;
  readonly sport: string;
  /** ISO 8601. */
  readonly startedAt: string;
  /** The start's local day, `YYYY-MM-DD`. */
  readonly localDate: string;
}

interface Job {
  readonly requestedAt: string;
  readonly locale: 'de' | 'en';
  /** Undefined if the activity was deleted or the gate refused: the job is dropped. */
  readonly activity: AnalysedActivity | undefined;
}

/**
 * The pending job of an activity: its request time, the user's language and the session block, with zones and drift
 * from the stream if Storage is configured. The egress gate (account active, both consents, rows locked until the
 * transaction ends) is checked before any activity data is read, so a job whose consent was withdrawn processes
 * nothing: it has no session block and is dropped. Without a block also if the activity was deleted.
 */
async function loadJob(tx: Transaction, storage: Storage | undefined, activityId: string): Promise<Job | undefined> {
  const pending = (
    await tx.execute<{ requested_at: string; locale: 'de' | 'en' }>(
      sql`select x.requested_at::text, p.locale
          from app.activity_analyses x join app.profiles p on p.user_id = x.user_id
          where x.activity_id = ${activityId} and x.status = 'pending'`,
    )
  ).rows[0];
  if (pending === undefined) return undefined;
  if (!(await aiEgressAllowed(tx, 'activity_analysis')))
    return { requestedAt: pending.requested_at, locale: pending.locale, activity: undefined };
  const row = (
    await tx.execute<
      StoredSession & {
        requested_at: string;
        locale: 'de' | 'en';
        deleted: boolean;
        started_at: string;
        local_date: string;
      }
    >(
      sql`select x.requested_at::text, p.locale, a.deleted_at is not null as deleted,
                 to_jsonb(a.started_at) #>> '{}' as started_at, app.local_date(a.started_at, a.time_zone)::text as local_date,
                 ${SESSION_COLUMNS}
          from app.activity_analyses x join app.activities a on a.id = x.activity_id
            join app.profiles p on p.user_id = x.user_id ${SESSION_JOINS}
          where x.activity_id = ${activityId} and x.status = 'pending'`,
    )
  ).rows[0];
  if (row === undefined) return undefined;
  if (row.deleted) return { requestedAt: row.requested_at, locale: row.locale, activity: undefined };
  const stream = await streamFacts(tx, storage, {
    id: activityId,
    localDate: row.local_date,
    maxHeartRate: row.max_heart_rate,
  });
  return {
    requestedAt: row.requested_at,
    locale: row.locale,
    activity: {
      session: sessionContext(row, stream),
      sport: row.sport,
      startedAt: row.started_at,
      localDate: row.local_date,
    },
  };
}

/**
 * The prompt's input for an activity: its session block and the user's context before it (same-sport history,
 * training load, strength, body weight, and nutrition and medication with the `ai_nutrition` consent), within the
 * size cap. Runs in the egress transaction, so the `ai_nutrition` consent holds until the call.
 */
export async function loadAnalysisInput(tx: Transaction, activity: AnalysedActivity): Promise<AnalysisInput> {
  const scope = { before: activity.startedAt, sport: activity.sport };
  const distanceM = activity.session.distanceM;
  return analysisInput({
    session: activity.session,
    comparableSessions: distanceM === null ? undefined : await comparableSessions(tx, { ...scope, distanceM }),
    trainingLoad: await trainingLoadContext(tx, { day: activity.localDate, at: activity.startedAt }),
    strength: await recentStrength(tx, { before: activity.startedAt }),
    weeklyHistory: await weeklyHistory(tx, scope),
    nutrition: await nutritionContext(tx, { day: activity.localDate }),
    medication: await medicationContext(tx, { day: activity.localDate }),
    body: await bodyContext(tx, { day: activity.localDate }),
    personalRecords: await personalRecords(tx, scope),
  });
}

/** The request is still the one the job loaded: a newer one (regenerate) is left alone. */
const sameRequest = (activityId: string, requestedAt: string) =>
  sql`activity_id = ${activityId} and status = 'pending' and requested_at = ${requestedAt}::timestamptz`;

/** Works one pending analysis. Returns what became of it; throws (after marking it `failed`) if the call failed. */
export async function analyse(
  deps: AnalysisDeps,
  userId: string,
  activityId: string,
): Promise<'ready' | 'dropped' | 'gone'> {
  const job = await withWorkerTx(deps.db, userId, (tx) => loadJob(tx, deps.storage, activityId));
  if (job === undefined) return 'gone';
  const write = (query: ReturnType<typeof sql>) => withWorkerTx(deps.db, userId, (tx) => tx.execute(query));
  const drop = sql`delete from app.activity_analyses where ${sameRequest(activityId, job.requestedAt)}`;
  const { activity } = job;
  if (activity === undefined) {
    await write(drop);
    return 'dropped';
  }
  let outcome;
  try {
    outcome = await runPrompt(deps, activityAnalysisPrompt, {
      userId,
      locale: job.locale,
      loadInput: (tx) => loadAnalysisInput(tx, activity),
    });
  } catch (error) {
    await write(
      sql`update app.activity_analyses set status = 'failed', completed_at = now()
          where ${sameRequest(activityId, job.requestedAt)}`,
    );
    throw error;
  }
  if (outcome.status !== 'done') {
    await write(drop);
    return 'dropped';
  }
  await write(
    sql`update app.activity_analyses
        set status = 'ready', text = ${outcome.output.analysis}, prompt = ${outcome.prompt},
            model_id = ${outcome.modelId}, locale = ${job.locale}, completed_at = now()
        where ${sameRequest(activityId, job.requestedAt)}`,
  );
  return 'ready';
}

/**
 * The worker job: works the oldest pending analyses, one at a time. A failure marks its analysis `failed` (the user
 * can regenerate it), is reported, and doesn't stop the others. Returns the number worked.
 */
export async function analysePending(deps: AnalysisDeps, report: (error: unknown) => void): Promise<number> {
  const pending = await withWorkerScanTx(deps.db, async (tx) => {
    const { rows } = await tx.execute<{ activity_id: string; user_id: string }>(
      sql`select activity_id, user_id from app.activity_analyses where status = 'pending'
          order by requested_at limit ${JOBS_PER_RUN}`,
    );
    return rows;
  });
  for (const row of pending) {
    try {
      await analyse(deps, row.user_id, row.activity_id);
    } catch (error) {
      report(error);
    }
  }
  return pending.length;
}
