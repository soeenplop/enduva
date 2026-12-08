import { sql } from 'drizzle-orm';
import { bigint, check, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { profiles } from './account.js';
import { app } from './app.js';

// Hevy sync (#293): a user's connection to their Hevy account through their personal Hevy API key. Row-level security,
// grants, the job queue and the functions are hand-written SQL in supabase/migrations.

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const inList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

/** Why the last sync failed; cleared by the next successful one. */
export const hevySyncErrors = ['invalid_key', 'unavailable', 'internal_error'] as const;

/**
 * One per user. The API key is AES-256-GCM encrypted by the API (`HEVY_KEY_ENCRYPTION_KEY`); the database never sees
 * it in clear. The webhook URL names `webhook_id`; Hevy sends the token the user configured there in its
 * `Authorization` header, which is checked against `webhook_token_hash` (SHA-256, hex).
 */
export const hevyConnections = app.table(
  'hevy_connections',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    apiKeyCiphertext: text('api_key_ciphertext').notNull(),
    webhookId: uuid('webhook_id').notNull().defaultRandom(),
    webhookTokenHash: text('webhook_token_hash').notNull(),
    /** When the initial import finished; null until then. */
    importedAt: timestamptz('imported_at'),
    /** When the last sync finished. */
    syncedAt: timestamptz('synced_at'),
    /** The `since` of the next incremental sync (Hevy's workout events). */
    eventsSince: timestamptz('events_since'),
    syncError: text('sync_error', { enum: hevySyncErrors }),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('hevy_connections_webhook_id_key').on(t.webhookId),
    check('hevy_connections_webhook_token_hash_check', sql`${t.webhookTokenHash} ~ '^[0-9a-f]{64}$'`),
    check('hevy_connections_sync_error_check', sql`${t.syncError} in (${inList(hevySyncErrors)})`),
    check('hevy_connections_api_key_ciphertext_check', sql`length(${t.apiKeyCiphertext}) between 1 and 1000`),
  ],
);

/**
 * Which Enduva workout each Hevy workout became, and the Hevy version it was imported at: the import's dedup. Kept on
 * disconnect, so reconnecting doesn't import the same workouts again. No foreign key to the workout: its tombstone is
 * purged, and the mapping then still tells the sync not to import it again.
 */
export const hevyWorkouts = app.table(
  'hevy_workouts',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    hevyWorkoutId: text('hevy_workout_id').notNull(),
    workoutId: uuid('workout_id').notNull(),
    /** Hevy's `updated_at` of the imported version. */
    hevyUpdatedAt: timestamptz('hevy_updated_at').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.hevyWorkoutId] }),
    check('hevy_workouts_hevy_workout_id_check', sql`length(${t.hevyWorkoutId}) between 1 and 100`),
  ],
);

/**
 * Which exercise of the library, or of the user's own, each Hevy exercise template stands for. No foreign key: a
 * custom exercise the user deletes is created again on the next import that needs it.
 */
export const hevyExercises = app.table(
  'hevy_exercises',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    templateId: text('template_id').notNull(),
    exerciseId: uuid('exercise_id').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.templateId] }),
    check('hevy_exercises_template_id_check', sql`length(${t.templateId}) between 1 and 100`),
  ],
);

/**
 * Which Enduva routine each Hevy routine became (#487), the Hevy version it was imported at, and the routine's version
 * the import wrote: a routine whose version moved on was edited in Enduva, and the next import leaves it alone. No
 * foreign key, like `hevy_workouts`: a routine the user deleted stays deleted.
 */
export const hevyRoutines = app.table(
  'hevy_routines',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    hevyRoutineId: text('hevy_routine_id').notNull(),
    routineId: uuid('routine_id').notNull(),
    /** The routine's `version` right after the import wrote it. */
    routineVersion: bigint('routine_version', { mode: 'number' }).notNull(),
    /** Hevy's `updated_at` of the imported version. */
    hevyUpdatedAt: timestamptz('hevy_updated_at').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.hevyRoutineId] }),
    check('hevy_routines_hevy_routine_id_check', sql`length(${t.hevyRoutineId}) between 1 and 100`),
  ],
);
