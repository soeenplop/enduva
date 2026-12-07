import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { profiles } from './account.js';
import { app } from './app.js';

// Strength training (task 2.2): routine folders, routines and logged workouts, all synced entities (ADR-0004). A
// routine is one entity with its exercises and target sets as jsonb, since the editor saves it as a whole. A workout's
// exercises and sets are entities of their own, so the Watch and the iPhone can log sets of one workout concurrently.
// Exercises are referenced by id without a foreign key: a custom exercise can be deleted while workouts keep its id.
// Row-level security, grants and triggers are hand-written SQL in supabase/migrations.

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const inList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

/** `hevy`: imported from the user's Hevy account (#293, src/hevy in apps/api). */
export const workoutSources = ['ios', 'watch', 'web', 'hevy'] as const;
export const workoutRecordingModes = ['watch_only', 'mirrored', 'phone_only', 'none'] as const;
export const workoutHealthkitSaveOwners = ['watch', 'iphone', 'none'] as const;
export const workoutHealthkitStatuses = ['recording', 'saved', 'lost'] as const;
export const workoutSetKinds = ['normal', 'warmup', 'drop', 'failure'] as const;

/** Most exercises per routine (and per workout, in the API). */
export const STRENGTH_MAX_EXERCISES = 50;

/** The sync columns every synced table has (ADR-0004 → Synced tables). */
const synced = () => ({
  id: uuid('id').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => profiles.userId, { onDelete: 'cascade' }),
  version: bigint('version', { mode: 'number' }).notNull().default(1),
  changeSeq: bigint('change_seq', { mode: 'number' }).notNull(),
  deletedAt: timestamptz('deleted_at'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
});

const textLength = (column: AnyPgColumn, max: number) =>
  sql`length(btrim(${column})) between 1 and ${sql.raw(String(max))} and length(${column}) <= ${sql.raw(String(max))}`;

export const routineFolders = app.table(
  'routine_folders',
  {
    ...synced(),
    name: text('name').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => [
    index('routine_folders_feed_idx').on(t.userId, t.changeSeq, t.id),
    index('routine_folders_purge_idx')
      .on(t.deletedAt)
      .where(sql`${t.deletedAt} is not null`),
    check('routine_folders_name_check', textLength(t.name, 100)),
  ],
);

export const routines = app.table(
  'routines',
  {
    ...synced(),
    /** A routine folder of the user, or null. No foreign key: a deleted folder leaves its routines unfiled. */
    folderId: uuid('folder_id'),
    name: text('name').notNull(),
    notes: text('notes'),
    sortOrder: integer('sort_order').notNull().default(0),
    /**
     * Ordered exercises with exercise id, superset group, rest and target sets (packages/contracts → RoutineData),
     * validated by the API.
     */
    exercises: jsonb('exercises')
      .notNull()
      .default(sql`'[]'::jsonb`),
  },
  (t) => [
    index('routines_feed_idx').on(t.userId, t.changeSeq, t.id),
    index('routines_purge_idx')
      .on(t.deletedAt)
      .where(sql`${t.deletedAt} is not null`),
    check('routines_name_check', textLength(t.name, 100)),
    check('routines_notes_check', sql`length(${t.notes}) between 1 and 4000`),
    check(
      'routines_exercises_check',
      sql`jsonb_typeof(${t.exercises}) = 'array' and jsonb_array_length(${t.exercises}) <= ${sql.raw(String(STRENGTH_MAX_EXERCISES))}`,
    ),
  ],
);

export const workouts = app.table(
  'workouts',
  {
    ...synced(),
    /** The routine it was started from. No foreign key: the routine can be deleted, the workout stays. */
    routineId: uuid('routine_id'),
    title: text('title').notNull(),
    startedAt: timestamptz('started_at').notNull(),
    /** Null while the workout is in progress. */
    endedAt: timestamptz('ended_at'),
    timeZone: text('time_zone').notNull(),
    notes: text('notes'),
    source: text('source', { enum: workoutSources }).notNull(),
    recordingMode: text('recording_mode', { enum: workoutRecordingModes }).notNull(),
    healthkitSaveOwner: text('healthkit_save_owner', { enum: workoutHealthkitSaveOwners }).notNull(),
    healthkitStatus: text('healthkit_status', { enum: workoutHealthkitStatuses }),
    healthkitWorkoutUuid: uuid('healthkit_workout_uuid'),
    avgHeartRate: doublePrecision('avg_heart_rate'),
    maxHeartRate: doublePrecision('max_heart_rate'),
    energyKcal: doublePrecision('energy_kcal'),
    /** Session RPE (CR10), the input of the strength training load (ADR-0006). */
    rpe: smallint('rpe'),
  },
  (t) => [
    index('workouts_feed_idx').on(t.userId, t.changeSeq, t.id),
    index('workouts_purge_idx')
      .on(t.deletedAt)
      .where(sql`${t.deletedAt} is not null`),
    index('workouts_started_at_idx').on(t.userId, t.startedAt),
    // The target of the composite foreign keys of its exercises: a child belongs to a workout of the same user.
    unique('workouts_id_user_id_key').on(t.id, t.userId),
    check('workouts_title_check', textLength(t.title, 200)),
    check('workouts_notes_check', sql`length(${t.notes}) between 1 and 4000`),
    check('workouts_time_zone_check', sql`length(${t.timeZone}) between 1 and 64`),
    check('workouts_ended_at_check', sql`${t.endedAt} >= ${t.startedAt}`),
    check('workouts_source_check', sql`${t.source} in (${inList(workoutSources)})`),
    check('workouts_recording_mode_check', sql`${t.recordingMode} in (${inList(workoutRecordingModes)})`),
    check(
      'workouts_healthkit_save_owner_check',
      sql`${t.healthkitSaveOwner} in (${inList(workoutHealthkitSaveOwners)})`,
    ),
    check('workouts_healthkit_status_check', sql`${t.healthkitStatus} in (${inList(workoutHealthkitStatuses)})`),
    check(
      'workouts_heart_rate_check',
      sql`${t.avgHeartRate} between 0 and 300 and ${t.maxHeartRate} between 0 and 300`,
    ),
    check('workouts_energy_kcal_check', sql`${t.energyKcal} between 0 and 100000`),
    check('workouts_rpe_check', sql`${t.rpe} between 1 and 10`),
  ],
);

export const workoutExercises = app.table(
  'workout_exercises',
  {
    ...synced(),
    workoutId: uuid('workout_id').notNull(),
    /** An exercise of the library or a custom one. No foreign key: a custom exercise can be deleted. */
    exerciseId: uuid('exercise_id').notNull(),
    sortOrder: integer('sort_order').notNull(),
    /** Exercises of a workout with the same group form a superset. */
    supersetGroup: smallint('superset_group'),
    notes: text('notes'),
  },
  (t) => [
    index('workout_exercises_feed_idx').on(t.userId, t.changeSeq, t.id),
    index('workout_exercises_purge_idx')
      .on(t.deletedAt)
      .where(sql`${t.deletedAt} is not null`),
    index('workout_exercises_workout_id_idx').on(t.workoutId),
    index('workout_exercises_exercise_id_idx').on(t.userId, t.exerciseId),
    unique('workout_exercises_id_user_id_key').on(t.id, t.userId),
    // Purging a workout's tombstone removes its exercises' too.
    foreignKey({ columns: [t.workoutId, t.userId], foreignColumns: [workouts.id, workouts.userId] }).onDelete(
      'cascade',
    ),
    check('workout_exercises_sort_order_check', sql`${t.sortOrder} >= 0`),
    check('workout_exercises_superset_group_check', sql`${t.supersetGroup} between 0 and 100`),
    check('workout_exercises_notes_check', sql`length(${t.notes}) between 1 and 4000`),
  ],
);

export const workoutSets = app.table(
  'workout_sets',
  {
    ...synced(),
    workoutExerciseId: uuid('workout_exercise_id').notNull(),
    sortOrder: integer('sort_order').notNull(),
    kind: text('kind', { enum: workoutSetKinds }).notNull(),
    weightKg: doublePrecision('weight_kg'),
    reps: integer('reps'),
    durationS: doublePrecision('duration_s'),
    distanceM: doublePrecision('distance_m'),
    rpe: doublePrecision('rpe'),
    /** Reps in reserve. */
    rir: smallint('rir'),
    /** Null while the set is not done yet. */
    completedAt: timestamptz('completed_at'),
  },
  (t) => [
    index('workout_sets_feed_idx').on(t.userId, t.changeSeq, t.id),
    index('workout_sets_purge_idx')
      .on(t.deletedAt)
      .where(sql`${t.deletedAt} is not null`),
    index('workout_sets_workout_exercise_id_idx').on(t.workoutExerciseId),
    foreignKey({
      columns: [t.workoutExerciseId, t.userId],
      foreignColumns: [workoutExercises.id, workoutExercises.userId],
    }).onDelete('cascade'),
    check('workout_sets_sort_order_check', sql`${t.sortOrder} >= 0`),
    check('workout_sets_kind_check', sql`${t.kind} in (${inList(workoutSetKinds)})`),
    // For an `assisted_bodyweight` exercise, the assistance.
    check('workout_sets_weight_kg_check', sql`${t.weightKg} between 0 and 1000`),
    check('workout_sets_reps_check', sql`${t.reps} between 0 and 10000`),
    check('workout_sets_duration_s_check', sql`${t.durationS} between 0 and 1e6`),
    check('workout_sets_distance_m_check', sql`${t.distanceM} between 0 and 1e6`),
    check('workout_sets_rpe_check', sql`${t.rpe} between 1 and 10`),
    check('workout_sets_rir_check', sql`${t.rir} between 0 and 20`),
  ],
);
