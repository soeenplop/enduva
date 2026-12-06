// The post-activity AI analysis (task 1.9). `app.activity_analyses` is both its state and its queue: a request
// (ingest or regenerate) sets the activity's row `pending`, and the worker's `analysePending` works the pending rows
// through the egress gate (`runPrompt`), which re-checks the account and both consents right before the call. A job
// the gate refuses, or one whose activity is gone, is dropped: its row is removed.
import { type Transaction, withWorkerScanTx, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { hasActiveConsent } from '../../consent/consent.js';
import { AI_FEATURES } from '../features.js';
import {
  ANALYSIS_MAX_LAPS,
  ANALYSIS_SUB_TYPES,
  type AnalysisInput,
  type AnalysisLap,
  activityAnalysisPrompt,
} from '../prompts/activity-analysis.js';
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

interface Job {
  readonly requestedAt: string;
  readonly locale: 'de' | 'en';
  readonly input: AnalysisInput | undefined;
}

type N = number | null;

/** An activity as stored, with its load: what the analysis's input is built from. */
export type StoredActivity = {
  sport: string;
  sub_type: string | null;
  duration_s: number;
  moving_time_s: N;
  distance_m: N;
  elevation_gain_m: N;
  avg_heart_rate: N;
  max_heart_rate: N;
  avg_speed_mps: N;
  avg_cadence: N;
  energy_kcal: N;
  rpe: N;
  load_value: N;
  load_method: string | null;
  laps: (AnalysisLap & { kind: string })[];
};

/**
 * The prompt's input from a stored activity. `subType` is a client-chosen slug, so only known sport variants are
 * sent; any other (it may be a personal label) is left out. Fixed key order, so the same activity always renders the
 * same request. Device laps and kilometre splits only (pool lengths say little), each without its index, kind or
 * offset.
 */
export function analysisInput(row: StoredActivity): AnalysisInput {
  return {
    sport: row.sport,
    subType: row.sub_type !== null && ANALYSIS_SUB_TYPES.has(row.sub_type) ? row.sub_type : null,
    durationS: row.duration_s,
    movingTimeS: row.moving_time_s,
    distanceM: row.distance_m,
    elevationGainM: row.elevation_gain_m,
    avgHeartRate: row.avg_heart_rate,
    maxHeartRate: row.max_heart_rate,
    avgSpeedMps: row.avg_speed_mps,
    avgCadence: row.avg_cadence,
    energyKcal: row.energy_kcal,
    rpe: row.rpe,
    load:
      row.load_value === null || row.load_method === null ? null : { value: row.load_value, method: row.load_method },
    laps: row.laps
      .filter((lap) => lap.kind !== 'pool_length')
      .slice(0, ANALYSIS_MAX_LAPS)
      .map(({ durationS, distanceM, avgHeartRate, avgSpeedMps }) => ({
        durationS,
        distanceM,
        avgHeartRate,
        avgSpeedMps,
      })),
  };
}

/** The pending job of an activity: its request time, the user's language and the prompt's input (none if deleted). */
async function loadJob(tx: Transaction, activityId: string): Promise<Job | undefined> {
  const row = (
    await tx.execute<StoredActivity & { requested_at: string; locale: 'de' | 'en'; deleted: boolean }>(
      sql`select x.requested_at::text, p.locale, a.deleted_at is not null as deleted, a.sport, a.sub_type,
                 a.duration_s, a.moving_time_s, a.distance_m, a.elevation_gain_m, a.avg_heart_rate, a.max_heart_rate,
                 a.avg_speed_mps, a.avg_cadence, a.energy_kcal, a.rpe, round(l.load_value::numeric, 1)::float8 as load_value,
                 l.method as load_method, a.laps
          from app.activity_analyses x join app.activities a on a.id = x.activity_id
            join app.profiles p on p.user_id = x.user_id left join app.activity_load l on l.activity_id = a.id
          where x.activity_id = ${activityId} and x.status = 'pending'`,
    )
  ).rows[0];
  if (row === undefined) return undefined;
  return { requestedAt: row.requested_at, locale: row.locale, input: row.deleted ? undefined : analysisInput(row) };
}

/** The request is still the one the job loaded: a newer one (regenerate) is left alone. */
const sameRequest = (activityId: string, requestedAt: string) =>
  sql`activity_id = ${activityId} and status = 'pending' and requested_at = ${requestedAt}::timestamptz`;

/** Works one pending analysis. Returns what became of it; throws (after marking it `failed`) if the call failed. */
export async function analyse(deps: AiDeps, userId: string, activityId: string): Promise<'ready' | 'dropped' | 'gone'> {
  const job = await withWorkerTx(deps.db, userId, (tx) => loadJob(tx, activityId));
  if (job === undefined) return 'gone';
  const write = (query: ReturnType<typeof sql>) => withWorkerTx(deps.db, userId, (tx) => tx.execute(query));
  const drop = sql`delete from app.activity_analyses where ${sameRequest(activityId, job.requestedAt)}`;
  if (job.input === undefined) {
    await write(drop);
    return 'dropped';
  }
  let outcome;
  try {
    outcome = await runPrompt(deps, activityAnalysisPrompt, { userId, input: job.input, locale: job.locale });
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
export async function analysePending(deps: AiDeps, report: (error: unknown) => void): Promise<number> {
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
