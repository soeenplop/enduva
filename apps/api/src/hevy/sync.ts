// The `hevy-sync` job (#293): imports a user's Hevy workouts as Enduva strength workouts. The first run pages through
// every workout (`GET /v1/workouts`); later runs read what changed since the last one (`GET /v1/workouts/events`),
// updates and deletes included. Each page is written in one worker transaction that holds the health-data consent
// lock (task 0.13a): without the consent nothing is fetched or written, and the connection waits for a new grant.
import { randomUUID } from 'node:crypto';

import { type Database, type Transaction, withWorkerScanTx, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { withHealthDataConsent } from '../consent/consent.js';
import { tombstoneChildren } from '../strength/entities.js';
import { refreshWorkoutLoad } from '../training-load/workout-load.js';
import { HevyApi, HevyApiError, type HevyWorkout, type HevyWorkoutEvent } from './hevy-api.js';
import { decryptApiKey, type HevyConfig } from './hevy-config.js';
import { customExercise, HEVY_LIBRARY_SLUGS, libraryNames, mapWorkout } from './mapping.js';

export const HEVY_QUEUE = 'hevy-sync';

export interface HevySyncJobData {
  readonly userId: string;
}

export interface HevySyncDeps {
  readonly db: Database;
  readonly config: HevyConfig;
}

/** What became of a run. Only these codes are logged: never workout data or the key. */
export type HevySyncOutcome = 'imported' | 'synced' | 'not_connected' | 'consent_required' | 'invalid_key';

type SyncError = 'invalid_key' | 'unavailable' | 'internal_error';

/** Records a failed run on the connection; no consent needed, nothing about the user is read. */
export const recordSyncError = (db: Database, userId: string, error: SyncError) =>
  withWorkerTx(db, userId, (tx) =>
    tx.execute(sql`update app.hevy_connections set sync_error = ${error} where user_id = app.current_user_id()`),
  );

interface Connection {
  readonly ciphertext: string;
  readonly imported: boolean;
  readonly since: string | null;
}

/**
 * Runs one sync. Hevy refusing the key is recorded (`invalid_key`) and the job completes: the user has to connect
 * again. Hevy being down or limiting us is recorded (`unavailable`) and thrown, so pg-boss retries.
 */
export async function runHevySync(deps: HevySyncDeps, { userId }: HevySyncJobData): Promise<HevySyncOutcome> {
  const { db, config } = deps;
  const read = await withHealthDataConsent(db, userId, async (tx) => {
    const { rows } = await tx.execute<{ ciphertext: string; imported: boolean; since: string | null }>(
      sql`select api_key_ciphertext as ciphertext, imported_at is not null as imported,
                 coalesce(events_since, imported_at)::text as since
          from app.hevy_connections where user_id = app.current_user_id()`,
    );
    return rows[0] ?? null;
  });
  if (read === undefined) return 'consent_required';
  if (read === null) return 'not_connected';
  const connection: Connection = read;
  const apiKey = decryptApiKey(config, userId, connection.ciphertext);
  if (apiKey === undefined) {
    await recordSyncError(db, userId, 'invalid_key');
    return 'invalid_key';
  }
  const api = new HevyApi(config.apiUrl, apiKey);
  // Changes during this run show up in the next one's events.
  const startedAt = new Date();
  try {
    const done = connection.imported
      ? await syncEvents(db, api, userId, new Date(connection.since!))
      : await importAll(db, api, userId);
    if (!done) return 'consent_required';
  } catch (error) {
    if (!(error instanceof HevyApiError)) throw error;
    if (error.kind === 'invalid_key') {
      await recordSyncError(db, userId, 'invalid_key');
      return 'invalid_key';
    }
    await recordSyncError(db, userId, 'unavailable');
    throw error;
  }
  const finished = await withHealthDataConsent(db, userId, (tx) =>
    tx.execute(
      sql`update app.hevy_connections set imported_at = coalesce(imported_at, now()), synced_at = now(),
            events_since = ${startedAt.toISOString()}::timestamptz, sync_error = null
          where user_id = app.current_user_id()`,
    ),
  );
  if (finished === undefined) return 'consent_required';
  return connection.imported ? 'synced' : 'imported';
}

/** The initial import, page by page. False if the consent was withdrawn meanwhile. */
async function importAll(db: Database, api: HevyApi, userId: string): Promise<boolean> {
  const exercises = new Map<string, string>();
  for (let page = 1; ; page++) {
    const { workouts, page_count: pages } = await api.workouts(page).catch(emptyOnNotFound({ workouts: [] }));
    const written = await withHealthDataConsent(db, userId, async (tx) => {
      for (const workout of workouts) await upsertWorkout(tx, api, workout, exercises);
      return true;
    });
    if (written === undefined) return false;
    if (page >= pages) return true;
  }
}

/** The changes since `since`, oldest first, so a workout's latest event wins. False if the consent was withdrawn. */
async function syncEvents(db: Database, api: HevyApi, userId: string, since: Date): Promise<boolean> {
  const events: HevyWorkoutEvent[] = [];
  for (let page = 1; ; page++) {
    const result = await api.events(since, page).catch(emptyOnNotFound({ events: [] }));
    events.push(...result.events);
    if (page >= result.page_count) break;
  }
  events.reverse();
  const exercises = new Map<string, string>();
  for (let i = 0; i < events.length; i += 10) {
    const written = await withHealthDataConsent(db, userId, async (tx) => {
      for (const event of events.slice(i, i + 10))
        if (event.type === 'updated') await upsertWorkout(tx, api, event.workout, exercises);
        else await deleteWorkout(tx, event.id);
      return true;
    });
    if (written === undefined) return false;
  }
  return true;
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
  const { rows } = await tx.execute<{ workout_id: string; current: boolean; live: boolean }>(
    sql`select m.workout_id, m.hevy_updated_at >= ${workout.updated_at}::timestamptz as current,
               exists (select from app.workouts w where w.id = m.workout_id and w.deleted_at is null) as live
        from app.hevy_workouts m where m.hevy_workout_id = ${workout.id}`,
  );
  const known = rows[0];
  if (known?.current === true) return;
  const record = (workoutId: string) =>
    tx.execute(
      sql`insert into app.hevy_workouts (user_id, hevy_workout_id, workout_id, hevy_updated_at)
          values (app.current_user_id(), ${workout.id}, ${workoutId}, ${workout.updated_at}::timestamptz)
          on conflict (user_id, hevy_workout_id) do update
            set workout_id = excluded.workout_id, hevy_updated_at = excluded.hevy_updated_at`,
    );
  if (known !== undefined && !known.live) {
    await record(known.workout_id);
    return;
  }

  const mapped = mapWorkout(workout);
  const exerciseIds: string[] = [];
  for (const exercise of mapped.exercises)
    exerciseIds.push(await resolveExercise(tx, api, exercise.templateId, exercise.title, exercises));

  await tx.execute(sql`select app.sync_begin()`);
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
}

/** Tombstones the Enduva workout of a Hevy workout deleted in Hevy, with its exercises and sets. */
export async function deleteWorkout(tx: Transaction, hevyWorkoutId: string): Promise<void> {
  const { rows } = await tx.execute<{ workout_id: string }>(
    sql`select workout_id from app.hevy_workouts where hevy_workout_id = ${hevyWorkoutId}`,
  );
  const workoutId = rows[0]?.workout_id;
  if (workoutId === undefined) return;
  await tx.execute(sql`select app.sync_begin()`);
  const { rowCount } = await tx.execute(
    sql`update app.workouts set deleted_at = now() where id = ${workoutId} and deleted_at is null`,
  );
  if ((rowCount ?? 0) === 0) return;
  await tombstoneChildren(tx, { workoutId });
  await refreshWorkoutLoad(tx, workoutId);
}

/**
 * The Enduva exercise of a Hevy exercise template: the one mapped before (if it still exists), else the library's by
 * the reviewed slug table or by name, else a new custom exercise from Hevy's template. Remembered per user.
 */
async function resolveExercise(
  tx: Transaction,
  api: HevyApi,
  templateId: string,
  title: string,
  cache: Map<string, string>,
): Promise<string> {
  const cached = cache.get(templateId);
  if (cached !== undefined) return cached;
  // RLS shows the library and the user's own exercises: a deleted custom exercise is gone.
  const { rows: mapped } = await tx.execute<{ id: string }>(
    sql`select e.id from app.hevy_exercises m join app.exercises e on e.id = m.exercise_id
        where m.template_id = ${templateId}`,
  );
  let exerciseId = mapped[0]?.id;
  if (exerciseId === undefined) {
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
    exerciseId = library[0]?.id ?? (await createCustomExercise(tx, api, templateId, title));
    await tx.execute(
      sql`insert into app.hevy_exercises (user_id, template_id, exercise_id)
          values (app.current_user_id(), ${templateId}, ${exerciseId})
          on conflict (user_id, template_id) do update set exercise_id = excluded.exercise_id`,
    );
  }
  cache.set(templateId, exerciseId);
  return exerciseId;
}

async function createCustomExercise(tx: Transaction, api: HevyApi, templateId: string, title: string) {
  const template = await api.exerciseTemplate(templateId).catch((error: unknown) => {
    if (error instanceof HevyApiError && error.kind === 'not_found') return undefined;
    throw error;
  });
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
  try {
    return await runHevySync(deps, job.data);
  } catch (error) {
    report(error);
    if (job.retryCount < job.retryLimit) throw new HevySyncAttemptFailed();
    const recorded: SyncError = error instanceof HevyApiError ? 'unavailable' : 'internal_error';
    try {
      await recordSyncError(deps.db, job.data.userId, recorded);
    } catch (failure) {
      report(failure);
    }
    return recorded;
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
 * The users whose sync is due, least recently synced first: never synced, or not for `HEVY_SYNC_MAX_AGE_HOURS`. A
 * refused key waits for the user to connect again. A user without the consent stays due, and the job finds it out.
 */
export async function dueHevySyncs(db: Database): Promise<string[]> {
  return withWorkerScanTx(db, async (tx) => {
    const { rows } = await tx.execute<{ user_id: string }>(
      sql`select user_id from app.hevy_connections
          where sync_error is distinct from 'invalid_key'
            and (synced_at is null or synced_at < now() - make_interval(hours => ${HEVY_SYNC_MAX_AGE_HOURS}))
          order by synced_at nulls first limit ${HEVY_POLL_BATCH}`,
    );
    return rows.map((row) => row.user_id);
  });
}
