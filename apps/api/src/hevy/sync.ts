// The `hevy-sync` job (#293): imports a user's Hevy workouts as Enduva strength workouts. The first run pages through
// every workout (`GET /v1/workouts`); later runs read what changed since the last one (`GET /v1/workouts/events`),
// updates and deletes included. Each step (one page fetched, decoded and written) runs in one worker transaction that
// holds the health-data consent lock (task 0.13a), so nothing is fetched or written once the consent is withdrawn, and
// locks this run's connection row: a disconnect or a new key ends the run, and overlapping runs of a user take turns.
import { randomUUID } from 'node:crypto';

import { type Database, type Transaction, withWorkerScanTx, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { removeWorkoutAnalysis } from '../ai/training/workout-analysis.js';
import { withHealthDataConsent } from '../consent/consent.js';
import { tombstoneChildren } from '../strength/entities.js';
import { refreshCompletion } from '../plans/completion.js';
import { refreshWorkoutLoad } from '../training-load/workout-load.js';
import {
  HevyApi,
  HevyApiError,
  type HevyExerciseTemplate,
  type HevyWorkout,
  type HevyWorkoutEvent,
} from './hevy-api.js';
import { decryptApiKey, type HevyConfig } from './hevy-config.js';
import { customExercise, HEVY_LIBRARY_SLUGS, libraryNames, mapWorkout } from './mapping.js';

export const HEVY_QUEUE = 'hevy-sync';
const HEVY_STEP_TIMEOUT_MS = 15_000;

export interface HevySyncJobData {
  readonly userId: string;
  /** The token hash at queue time. Jobs queued before generation fencing have only the user ID. */
  readonly connectionGeneration?: string;
}

export interface HevySyncDeps {
  readonly db: Database;
  readonly config: HevyConfig;
}

export interface HevySyncOptions {
  /** pg-boss aborts it when the attempt expires: no request or write follows. */
  readonly signal?: AbortSignal | undefined;
  /** pg-boss won't retry: an unexpected failure is recorded as `internal_error`. */
  readonly lastAttempt?: boolean;
}

/** What became of a run. Only these codes are logged: never workout data or the key. */
export type HevySyncOutcome = 'imported' | 'synced' | 'not_connected' | 'consent_required' | 'invalid_key';

type SyncError = 'invalid_key' | 'unavailable' | 'internal_error';

/** One run: whose, on which connection (its webhook token hash, new on every connect), and its abort signal. */
interface Run {
  readonly db: Database;
  readonly userId: string;
  readonly connection: string;
  readonly signal: AbortSignal | undefined;
}

/** Ends a run quietly: the consent was withdrawn, or the connection is gone or replaced. */
class Stop {
  constructor(readonly outcome: 'consent_required' | 'not_connected') {}
}

async function lockConnection(tx: Transaction, run: Run): Promise<boolean> {
  run.signal?.throwIfAborted();
  const { rows } = await tx.execute(
    sql`select from app.hevy_connections
        where user_id = app.current_user_id() and webhook_token_hash = ${run.connection} for update`,
  );
  run.signal?.throwIfAborted();
  return rows.length > 0;
}

/**
 * Runs `fn` as one step of the run: unless aborted, under the consent lock and on the run's connection, locked until
 * the step commits. Throws `Stop` without running `fn` if either is gone.
 */
async function step<T>(run: Run, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  run.signal?.throwIfAborted();
  const result = await withHealthDataConsent(run.db, run.userId, async (tx) => {
    if (!(await lockConnection(tx, run))) return new Stop('not_connected');
    const value = await fn(tx);
    run.signal?.throwIfAborted();
    return { value };
  });
  if (result === undefined) throw new Stop('consent_required');
  if (result instanceof Stop) throw result;
  return result.value;
}

type StepApi = (signal: AbortSignal) => HevyApi;

/** One deadline for all Hevy requests in a locked step, including every template lookup. */
function hevyStep<T>(run: Run, api: StepApi, fn: (tx: Transaction, client: HevyApi) => Promise<T>): Promise<T> {
  return step(run, async (tx) => {
    const deadline = AbortSignal.timeout(HEVY_STEP_TIMEOUT_MS);
    const signal = run.signal === undefined ? deadline : AbortSignal.any([run.signal, deadline]);
    const value = await fn(tx, api(signal));
    if (deadline.aborted) throw new HevyApiError('unavailable', undefined);
    return value;
  });
}

/** Records a failed run on its connection (not on a newer one); no consent needed, nothing about the user is read. */
const recordSyncError = (run: Run, error: SyncError) =>
  withWorkerTx(run.db, run.userId, async (tx) => {
    if (!(await lockConnection(tx, run))) return;
    await tx.execute(
      sql`update app.hevy_connections set sync_error = ${error}
          where user_id = app.current_user_id() and webhook_token_hash = ${run.connection}`,
    );
    run.signal?.throwIfAborted();
  });

/**
 * Runs one sync. Hevy refusing the key is recorded (`invalid_key`) and the job completes: the user has to connect
 * again. Hevy being down or limiting us is recorded (`unavailable`) and thrown, so pg-boss retries.
 */
export async function runHevySync(
  deps: HevySyncDeps,
  { userId, connectionGeneration }: HevySyncJobData,
  { signal, lastAttempt = false }: HevySyncOptions = {},
): Promise<HevySyncOutcome> {
  const { db, config } = deps;
  signal?.throwIfAborted();
  const read = await withHealthDataConsent(db, userId, async (tx) => {
    signal?.throwIfAborted();
    const { rows } = await tx.execute<{
      ciphertext: string;
      connection: string;
      imported: boolean;
      since: string | null;
    }>(
      sql`select api_key_ciphertext as ciphertext, webhook_token_hash as connection,
                 imported_at is not null as imported, coalesce(events_since, imported_at)::text as since
          from app.hevy_connections where user_id = app.current_user_id()`,
    );
    return rows[0] ?? null;
  });
  if (read === undefined) return 'consent_required';
  if (read === null || (connectionGeneration !== undefined && read.connection !== connectionGeneration))
    return 'not_connected';
  const run: Run = { db, userId, connection: read.connection, signal };
  const apiKey = decryptApiKey(config, userId, read.ciphertext);
  if (apiKey === undefined) {
    await recordSyncError(run, 'invalid_key');
    return 'invalid_key';
  }
  const api = (stepSignal: AbortSignal) => new HevyApi(config.apiUrl, apiKey, fetch, stepSignal);
  // Changes during this run show up in the next one's events.
  const startedAt = new Date().toISOString();
  try {
    // The initial import keeps the checkpoint of its first attempt: after the full list, the events since then catch
    // what changed meanwhile, deletes of workouts imported by an earlier, failed attempt included.
    const since = read.imported ? read.since! : await step(run, (tx) => checkpoint(tx, startedAt));
    if (!read.imported) await importAll(run, api);
    const events = await readEvents(run, api, new Date(since));
    // A deletion can shift an unchanged workout into a page already read, leaving no event for that workout.
    // Rescan once before applying the events, with the same per-page lock and deadline as the first pass.
    if (!read.imported && events.some((event) => event.type === 'deleted')) await importAll(run, api);
    await applyEvents(run, api, events);
    await step(run, (tx) =>
      tx.execute(
        sql`update app.hevy_connections set imported_at = coalesce(imported_at, now()), synced_at = now(),
              events_since = ${startedAt}::timestamptz, sync_error = null
            where user_id = app.current_user_id()`,
      ),
    );
  } catch (error) {
    if (error instanceof Stop) return error.outcome;
    if (signal?.aborted) throw error;
    if (error instanceof HevyApiError && error.kind === 'invalid_key') {
      await recordSyncError(run, 'invalid_key');
      return 'invalid_key';
    }
    if (error instanceof HevyApiError) await recordSyncError(run, 'unavailable');
    else if (lastAttempt) await recordSyncError(run, 'internal_error');
    throw error;
  }
  return read.imported ? 'synced' : 'imported';
}

/** The initial import's checkpoint: its first attempt's start, kept by every retry. */
async function checkpoint(tx: Transaction, startedAt: string): Promise<string> {
  const { rows } = await tx.execute<{ since: string }>(
    sql`update app.hevy_connections set events_since = coalesce(events_since, ${startedAt}::timestamptz)
        where user_id = app.current_user_id() returning events_since::text as since`,
  );
  return rows[0]!.since;
}

/** The initial import, page by page, each page fetched and written in one step. */
async function importAll(run: Run, api: StepApi): Promise<void> {
  const exercises = new Map<string, string>();
  for (let page = 1; ; page++) {
    const pages = await hevyStep(run, api, async (tx, client) => {
      const result = await client.workouts(page).catch(emptyOnNotFound({ workouts: [] }));
      for (const workout of result.workouts) await upsertWorkout(tx, client, workout, exercises);
      return result.page_count;
    });
    if (page >= pages) return;
  }
}

/** The changes since `since`, oldest first, so a workout's latest event wins. */
async function readEvents(run: Run, api: StepApi, since: Date): Promise<HevyWorkoutEvent[]> {
  const events: HevyWorkoutEvent[] = [];
  for (let page = 1; ; page++) {
    const result = await hevyStep(run, api, (_tx, client) =>
      client.events(since, page).catch(emptyOnNotFound({ events: [] })),
    );
    events.push(...result.events);
    if (page >= result.page_count) break;
  }
  return events.reverse();
}

async function applyEvents(run: Run, api: StepApi, events: readonly HevyWorkoutEvent[]): Promise<void> {
  const exercises = new Map<string, string>();
  for (let i = 0; i < events.length; i += 10)
    await hevyStep(run, api, async (tx, client) => {
      for (const event of events.slice(i, i + 10))
        if (event.type === 'updated') await upsertWorkout(tx, client, event.workout, exercises);
        else await deleteWorkout(tx, event.id);
    });
}

/** Hevy answers 404 for a page past the last, which an empty list can be: an empty page. */
const emptyOnNotFound =
  <T extends object>(empty: T) =>
  (error: unknown): T & { page_count: number } => {
    if (error instanceof HevyApiError && error.kind === 'not_found') return { ...empty, page_count: 0 };
    throw error;
  };

/**
 * Creates or replaces the Enduva workout of a Hevy workout, unless this version is imported already (by Hevy's
 * `updated_at`). A workout the user deleted in Enduva stays deleted. A replaced workout's exercises and sets become
 * tombstones and are written anew, like a device's edit of a whole workout. Requests the training-load recompute.
 */
export async function upsertWorkout(
  tx: Transaction,
  api: HevyApi,
  workout: HevyWorkout,
  exercises: Map<string, string>,
): Promise<void> {
  // The writer lock first: what the mapping and a device's delete say is decided under it.
  await tx.execute(sql`select app.sync_begin()`);
  const { rows } = await tx.execute<{ workout_id: string; current: boolean; live: boolean }>(
    sql`select m.workout_id, m.hevy_updated_at >= ${workout.updated_at}::timestamptz as current,
               exists (select from app.workouts w where w.id = m.workout_id and w.deleted_at is null) as live
        from app.hevy_workouts m where m.hevy_workout_id = ${workout.id}`,
  );
  const known = rows[0];
  if (known?.current === true) return;
  // A new mapping is a plain insert: should another attempt have mapped the workout meanwhile, its primary key fails
  // this transaction rather than letting the workout be imported twice.
  const record = (workoutId: string) =>
    known === undefined
      ? tx.execute(
          sql`insert into app.hevy_workouts (user_id, hevy_workout_id, workout_id, hevy_updated_at)
              values (app.current_user_id(), ${workout.id}, ${workoutId}, ${workout.updated_at}::timestamptz)`,
        )
      : tx.execute(
          sql`update app.hevy_workouts set hevy_updated_at = ${workout.updated_at}::timestamptz
              where hevy_workout_id = ${workout.id}`,
        );
  if (known !== undefined && !known.live) {
    await record(known.workout_id);
    return;
  }

  const mapped = mapWorkout(workout);
  const exerciseIds: string[] = [];
  for (const exercise of mapped.exercises)
    exerciseIds.push(await resolveExercise(tx, hevyTemplates(api), exercise.templateId, exercise.title, exercises));

  const workoutId = known?.workout_id ?? randomUUID();
  if (known === undefined)
    await tx.execute(
      sql`insert into app.workouts (id, user_id, title, started_at, ended_at, time_zone, notes, source, recording_mode,
                                    healthkit_save_owner)
          select ${workoutId}, p.user_id, ${mapped.title}, ${mapped.startedAt}, ${mapped.endedAt}, p.time_zone,
                 ${mapped.notes}, 'hevy', 'none', 'none'
          from app.profiles p where p.user_id = app.current_user_id()`,
    );
  else {
    await tx.execute(
      sql`update app.workouts set title = ${mapped.title}, started_at = ${mapped.startedAt},
            ended_at = ${mapped.endedAt}, notes = ${mapped.notes}
          where id = ${workoutId}`,
    );
    await tombstoneChildren(tx, { workoutId });
  }
  for (const [index, exercise] of mapped.exercises.entries()) {
    const workoutExerciseId = randomUUID();
    await tx.execute(
      sql`insert into app.workout_exercises (id, user_id, workout_id, exercise_id, sort_order, superset_group, notes)
          values (${workoutExerciseId}, app.current_user_id(), ${workoutId}, ${exerciseIds[index]!},
                  ${exercise.sortOrder}, ${exercise.supersetGroup}, ${exercise.notes})`,
    );
    for (const set of exercise.sets)
      await tx.execute(
        sql`insert into app.workout_sets (id, user_id, workout_exercise_id, sort_order, kind, weight_kg, reps,
                                          duration_s, distance_m, rpe, completed_at)
            values (${randomUUID()}, app.current_user_id(), ${workoutExerciseId}, ${set.sortOrder}, ${set.kind},
                    ${set.weightKg}, ${set.reps}, ${set.durationS}, ${set.distanceM}, ${set.rpe}, ${set.completedAt})`,
      );
  }
  await record(workoutId);
  await refreshWorkoutLoad(tx, workoutId);
  await refreshCompletion(tx, { kind: 'workout', id: workoutId }, known === undefined);
}

/** Tombstones the Enduva workout of a Hevy workout deleted in Hevy, with its exercises and sets. */
export async function deleteWorkout(tx: Transaction, hevyWorkoutId: string): Promise<void> {
  await tx.execute(sql`select app.sync_begin()`);
  const { rows } = await tx.execute<{ workout_id: string }>(
    sql`select workout_id from app.hevy_workouts where hevy_workout_id = ${hevyWorkoutId}`,
  );
  const workoutId = rows[0]?.workout_id;
  if (workoutId === undefined) return;
  const { rowCount } = await tx.execute(
    sql`update app.workouts set deleted_at = now() where id = ${workoutId} and deleted_at is null`,
  );
  if ((rowCount ?? 0) === 0) return;
  await tombstoneChildren(tx, { workoutId });
  await removeWorkoutAnalysis(tx, workoutId);
  await refreshWorkoutLoad(tx, workoutId);
  await refreshCompletion(tx, { kind: 'workout', id: workoutId }, false);
}

/** A Hevy exercise template by id; undefined when Hevy has none (a deleted custom exercise). */
export type TemplateLookup = (templateId: string) => Promise<HevyExerciseTemplate | undefined>;

/** Asks Hevy for a template: `404` is no template. */
export const hevyTemplates =
  (api: HevyApi): TemplateLookup =>
  (templateId) =>
    api.exerciseTemplate(templateId).catch((error: unknown) => {
      if (error instanceof HevyApiError && error.kind === 'not_found') return undefined;
      throw error;
    });

/**
 * The Enduva exercise a Hevy exercise template stands for without asking Hevy: the one mapped before (if it still
 * exists, `mapped`), else the library's by the reviewed slug table or by name. Undefined: it needs a custom exercise.
 */
export async function knownExercise(
  tx: Transaction,
  templateId: string,
  title: string,
): Promise<{ readonly id: string; readonly mapped: boolean } | undefined> {
  // RLS shows the library and the user's own exercises: a deleted custom exercise is gone.
  const { rows: mapped } = await tx.execute<{ id: string }>(
    sql`select e.id from app.hevy_exercises m join app.exercises e on e.id = m.exercise_id
        where m.template_id = ${templateId}`,
  );
  if (mapped[0] !== undefined) return { id: mapped[0].id, mapped: true };
  const names = libraryNames(title);
  const slug = HEVY_LIBRARY_SLUGS[names[0]!] ?? null;
  const nameArray = sql`array[${sql.join(
    names.map((name) => sql`${name}`),
    sql`, `,
  )}]::text[]`;
  const { rows: library } = await tx.execute<{ id: string }>(
    sql`select e.id from app.exercises e join app.exercise_translations t on t.exercise_id = e.id
        where e.owner_user_id is null and (e.slug = ${slug} or lower(t.name) = any(${nameArray}))
        order by e.slug = ${slug} desc nulls last, array_position(${nameArray}, lower(t.name)), e.slug
        limit 1`,
  );
  return library[0] === undefined ? undefined : { id: library[0].id, mapped: false };
}

/**
 * The Enduva exercise of a Hevy exercise template: `knownExercise`, else a new custom exercise from the template
 * `templates` gives. Remembered per user.
 */
export async function resolveExercise(
  tx: Transaction,
  templates: TemplateLookup,
  templateId: string,
  title: string,
  cache: Map<string, string>,
): Promise<string> {
  const cached = cache.get(templateId);
  if (cached !== undefined) return cached;
  const known = await knownExercise(tx, templateId, title);
  const exerciseId = known?.id ?? (await createCustomExercise(tx, await templates(templateId), title));
  if (known?.mapped !== true)
    await tx.execute(
      sql`insert into app.hevy_exercises (user_id, template_id, exercise_id)
          values (app.current_user_id(), ${templateId}, ${exerciseId})
          on conflict (user_id, template_id) do update set exercise_id = excluded.exercise_id`,
    );
  cache.set(templateId, exerciseId);
  return exerciseId;
}

async function createCustomExercise(tx: Transaction, template: HevyExerciseTemplate | undefined, title: string) {
  const custom = customExercise(title, template);
  const { rows } = await tx.execute<{ id: string }>(
    sql`insert into app.exercises (owner_user_id, type, equipment, primary_muscles, secondary_muscles)
        values (app.current_user_id(), ${custom.type}, ${custom.equipment},
                ${`{${custom.primaryMuscles.join(',')}}`}::text[], ${`{${custom.secondaryMuscles.join(',')}}`}::text[])
        returning id`,
  );
  const id = rows[0]!.id;
  // In the user's language, which is the one Hevy's titles come in.
  await tx.execute(
    sql`insert into app.exercise_translations (exercise_id, locale, name)
        select ${id}, p.locale, ${custom.name} from app.profiles p where p.user_id = app.current_user_id()`,
  );
  return id;
}

// Job boundary -------------------------------------------------------------------------------------------------------

/** What a failed attempt hands pg-boss, which stores it in the job row: a fixed message, no cause, no data. */
export class HevySyncAttemptFailed extends Error {
  override readonly name = 'HevySyncAttemptFailed';

  constructor() {
    super('Hevy sync attempt failed');
  }
}

export interface HevySyncJob {
  readonly data: HevySyncJobData;
  readonly retryCount: number;
  readonly retryLimit: number;
  readonly signal?: AbortSignal;
}

/**
 * Runs the sync; a failure is reported (scrubbed log, error tracking) and pg-boss gets only `HevySyncAttemptFailed`,
 * so it retries without storing any detail. After the last attempt the failure is recorded on the connection
 * (`unavailable` stays as recorded, anything else becomes `internal_error`) and the job completes.
 */
export async function handleHevySyncJob(
  deps: HevySyncDeps,
  job: HevySyncJob,
  report: (error: unknown) => void,
): Promise<HevySyncOutcome | SyncError> {
  const lastAttempt = job.retryCount >= job.retryLimit;
  try {
    return await runHevySync(deps, job.data, { signal: job.signal, lastAttempt });
  } catch (error) {
    report(error);
    if (!lastAttempt || job.signal?.aborted === true) throw new HevySyncAttemptFailed();
    return error instanceof HevyApiError ? 'unavailable' : 'internal_error';
  }
}

/**
 * How often the worker queues the syncs that are due. Hevy's webhook reports only new workouts, so a workout changed or
 * deleted in Hevy arrives with the next poll: within about `HEVY_SYNC_MAX_AGE_HOURS` and an interval.
 */
export const HEVY_POLL_INTERVAL_MS = 60 * 60 * 1000;
export const HEVY_SYNC_MAX_AGE_HOURS = 6;
const HEVY_POLL_BATCH = 1000;

/**
 * Queues the syncs that are due and returns those users, least recently synced first: never synced, or not for
 * `HEVY_SYNC_MAX_AGE_HOURS`, with an active health-data consent (app.queue_due_hevy_syncs, which checks the account and
 * inserts the jobs in one statement). A refused key waits for the user to connect again.
 */
export async function queueDueHevySyncs(db: Database, limit = HEVY_POLL_BATCH): Promise<string[]> {
  return withWorkerScanTx(db, async (tx) => {
    const { rows } = await tx.execute<{ user_id: string }>(
      sql`select user_id from app.queue_due_hevy_syncs(${HEVY_SYNC_MAX_AGE_HOURS}, ${limit}) as user_id`,
    );
    return rows.map((row) => row.user_id);
  });
}
