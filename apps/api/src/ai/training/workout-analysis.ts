// The strength workout analysis (#520), worked like the activity analysis (analysis.ts): `app.workout_analyses` is
// both its state and its queue. A request (a finished workout's sync push, or regenerate) sets the workout's row
// `pending`, and the worker's `analysePendingWorkouts` works the pending rows through the egress gate (`runPrompt`),
// which re-checks the account and both consents right before the call. A job the gate refuses, or one whose workout is
// gone or not finished, is dropped: its row is removed.
import { type Transaction, withWorkerScanTx, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { bodyContext } from '../context/body.js';
import { medicationContext } from '../context/medication.js';
import { nutritionContext } from '../context/nutrition.js';
import { recentEndurance } from '../context/recent-endurance.js';
import { recentStrength } from '../context/strength.js';
import { strengthOverview } from '../context/strength-overview.js';
import { trainingLoadContext } from '../context/training-load.js';
import { type StoredWorkout, workoutBlocks } from '../context/workout.js';
import { aiEgressAllowed } from '../egress.js';
import { type WorkoutAnalysisInput, workoutAnalysisInput, workoutAnalysisPrompt } from '../prompts/workout-analysis.js';
import { type AiDeps, runPrompt } from '../run.js';
import { tryLockAiQuota, withinQuota } from '../usage.js';
import { ANALYSE_ON_INGEST_DAYS, analysisConsented } from './analysis.js';

/** Jobs per worker run; the rest wait for the next. */
const JOBS_PER_RUN = 10;

/** Sets the workout's analysis `pending` (a new request), unless it already is. */
export async function queueWorkoutAnalysis(tx: Transaction, workoutId: string): Promise<void> {
  await tx.execute(
    sql`insert into app.workout_analyses as x (workout_id, user_id, status)
        values (${workoutId}, app.current_user_id(), 'pending')
        on conflict (workout_id) do update
          set status = 'pending', text = null, prompt = null, model_id = null, locale = null,
              requested_at = clock_timestamp(), completed_at = null
          where x.status <> 'pending'`,
  );
}

/**
 * Removes a deleted workout's analysis, so a later sync restore never brings back a stale one. Only for a real delete
 * (REST, sync, Hevy): an edit, e.g. a Hevy update that replaces the exercises, keeps it.
 */
export async function removeWorkoutAnalysis(tx: Transaction, workoutId: string): Promise<void> {
  await tx.execute(sql`delete from app.workout_analyses where workout_id = ${workoutId}`);
}

/**
 * On ingest (the sync push's `afterApply` of a workout): queues the analysis of a recent, finished workout that has
 * none yet, if the user has both consents and quota left (checked under the user's quota lock, as for activities).
 * A workout is pushed again while it is logged and when it is finished, so only the first push of a finished one
 * queues it; the worker reads its sets when it runs.
 */
export async function queueWorkoutAnalysisOnIngest(tx: Transaction, workoutId: string, quota: number): Promise<void> {
  const { rows } = await tx.execute(
    sql`select from app.workouts w where w.id = ${workoutId} and w.deleted_at is null and w.ended_at is not null
          and w.started_at > now() - make_interval(days => ${ANALYSE_ON_INGEST_DAYS})
          and not exists (select from app.workout_analyses x where x.workout_id = w.id)`,
  );
  if (rows.length === 0 || !(await analysisConsented(tx))) return;
  if (!(await tryLockAiQuota(tx)) || !(await withinQuota(tx, quota))) return;
  await queueWorkoutAnalysis(tx, workoutId);
}

/** The analysed workout: its row and the scope of the other blocks. */
interface AnalysedWorkout extends StoredWorkout {
  /** The start's local day, `YYYY-MM-DD`. */
  readonly local_date: string;
}

interface Job {
  readonly requestedAt: string;
  readonly locale: 'de' | 'en';
  /** Undefined if the workout was deleted or isn't finished, or the gate refused: the job is dropped. */
  readonly workout: AnalysedWorkout | undefined;
}

/**
 * The pending job of a workout: its request time, the user's language and the workout's row. The egress gate is
 * checked before any workout data is read, so a job whose consent was withdrawn processes nothing and is dropped.
 */
async function loadJob(tx: Transaction, workoutId: string): Promise<Job | undefined> {
  const pending = (
    await tx.execute<{ requested_at: string; locale: 'de' | 'en' }>(
      sql`select x.requested_at::text, p.locale
          from app.workout_analyses x join app.profiles p on p.user_id = x.user_id
          where x.workout_id = ${workoutId} and x.status = 'pending'`,
    )
  ).rows[0];
  if (pending === undefined) return undefined;
  const job = { requestedAt: pending.requested_at, locale: pending.locale };
  if (!(await aiEgressAllowed(tx, 'workout_analysis'))) return { ...job, workout: undefined };
  const row = (
    await tx.execute<AnalysedWorkout & Record<string, unknown>>(
      sql`select to_jsonb(w.started_at) #>> '{}' as started_at, app.local_date(w.started_at, w.time_zone)::text as local_date,
                 extract(epoch from (w.ended_at - w.started_at))::float8 / 60 as duration_min, w.rpe,
                 l.load_value::float8 as load, w.avg_heart_rate, w.max_heart_rate, w.energy_kcal
          from app.workouts w left join app.workout_load l on l.workout_id = w.id
          where w.id = ${workoutId} and w.deleted_at is null and w.ended_at is not null`,
    )
  ).rows[0];
  return { ...job, workout: row };
}

/**
 * The prompt's input for a workout: its workout and progression blocks and the user's context before it (recent
 * endurance, training load, other strength workouts, the strength overview, body weight, and nutrition and medication with the
 * `ai_nutrition` consent), within the size cap. Runs in the egress transaction, so the consents hold until the call.
 */
export async function loadWorkoutAnalysisInput(
  tx: Transaction,
  workoutId: string,
  workout: AnalysedWorkout,
  locale: 'de' | 'en',
): Promise<WorkoutAnalysisInput> {
  const day = workout.local_date;
  const before = workout.started_at;
  return workoutAnalysisInput({
    ...(await workoutBlocks(tx, { workoutId, workout, locale })),
    recentEndurance: await recentEndurance(tx, { before }),
    trainingLoad: await trainingLoadContext(tx, { day, at: before }),
    strength: await recentStrength(tx, { before }),
    strengthOverview: await strengthOverview(tx, { before }),
    nutrition: await nutritionContext(tx, { day }),
    medication: await medicationContext(tx, { day }),
    body: await bodyContext(tx, { at: before }),
  });
}

/** The request is still the one the job loaded: a newer one (regenerate) is left alone. */
const sameRequest = (workoutId: string, requestedAt: string) =>
  sql`workout_id = ${workoutId} and status = 'pending' and requested_at = ${requestedAt}::timestamptz`;

/** Works one pending analysis. Returns what became of it; throws (after marking it `failed`) if the call failed. */
export async function analyseWorkout(
  deps: AiDeps,
  userId: string,
  workoutId: string,
): Promise<'ready' | 'dropped' | 'gone'> {
  const job = await withWorkerTx(deps.db, userId, (tx) => loadJob(tx, workoutId));
  if (job === undefined) return 'gone';
  const write = (query: ReturnType<typeof sql>) => withWorkerTx(deps.db, userId, (tx) => tx.execute(query));
  const drop = sql`delete from app.workout_analyses where ${sameRequest(workoutId, job.requestedAt)}`;
  const { workout } = job;
  if (workout === undefined) {
    await write(drop);
    return 'dropped';
  }
  let outcome;
  try {
    outcome = await runPrompt(deps, workoutAnalysisPrompt, {
      userId,
      locale: job.locale,
      loadInput: (tx) => loadWorkoutAnalysisInput(tx, workoutId, workout, job.locale),
    });
  } catch (error) {
    await write(
      sql`update app.workout_analyses set status = 'failed', completed_at = now()
          where ${sameRequest(workoutId, job.requestedAt)}`,
    );
    throw error;
  }
  if (outcome.status !== 'done') {
    await write(drop);
    return 'dropped';
  }
  await write(
    sql`update app.workout_analyses
        set status = 'ready', text = ${outcome.output.analysis}, prompt = ${outcome.prompt},
            model_id = ${outcome.modelId}, locale = ${job.locale}, completed_at = now()
        where ${sameRequest(workoutId, job.requestedAt)}`,
  );
  return 'ready';
}

/**
 * The worker job: works the oldest pending workout analyses, one at a time. A failure marks its analysis `failed`,
 * is reported, and doesn't stop the others. Returns the number worked.
 */
export async function analysePendingWorkouts(deps: AiDeps, report: (error: unknown) => void): Promise<number> {
  const pending = await withWorkerScanTx(deps.db, async (tx) => {
    const { rows } = await tx.execute<{ workout_id: string; user_id: string }>(
      sql`select workout_id, user_id from app.workout_analyses where status = 'pending'
          order by requested_at limit ${JOBS_PER_RUN}`,
    );
    return rows;
  });
  for (const row of pending) {
    try {
      await analyseWorkout(deps, row.user_id, row.workout_id);
    } catch (error) {
      report(error);
    }
  }
  return pending.length;
}
