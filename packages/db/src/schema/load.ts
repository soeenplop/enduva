import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  doublePrecision,
  foreignKey,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

import { profiles } from './account.js';
import { activities } from './activity.js';
import { app } from './app.js';
import { workouts } from './strength.js';

// Training load (tasks 1.12b and 2.12, ADR-0006, docs/plan/03-domain-model.md → Endurance). Row-level security and grants are
// hand-written SQL in db/migrations.

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const inList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

export const thresholdSources = ['auto', 'user', 'apple_health'] as const;
export const loadMethods = ['trimp', 'hrtss', 'rtss', 'stss', 'srpe_if'] as const;
/** The scale of a user's loads (`profiles.load_model`, #699): Banister's TRIMP^exp or the TSS family. */
export const loadModels = ['trimp', 'tss'] as const;

/**
 * A user's thresholds from `valid_from` on (ADR-0006 → Threshold auto-estimation). `user` rows are the user's manual
 * overrides, `apple_health` rows hold heart-rate zone boundaries synced from Apple Health (iOS 27+, #702), and `auto`
 * rows hold the worker's estimates. A null value is not set: on a given day each threshold comes from the latest `user`
 * row that sets it, else the latest `auto` row, while heart-rate zone boundaries follow `user` > `apple_health` >
 * threshold-derived estimates.
 */
export const userThresholds = app.table(
  'user_thresholds',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    source: text('source', { enum: thresholdSources }).notNull(),
    /** First local day the values apply to. */
    validFrom: date('valid_from', { mode: 'string' }).notNull(),
    hrMax: doublePrecision('hr_max'),
    hrRest: doublePrecision('hr_rest'),
    lthr: doublePrecision('lthr'),
    /** Running threshold pace as a speed. */
    thresholdSpeedMps: doublePrecision('threshold_speed_mps'),
    /** Critical swim speed. */
    cssMps: doublePrecision('css_mps'),
    /** Four ascending heart-rate boundaries in bpm splitting Z1–Z5 (`source = 'user'` overrides or `source = 'apple_health'` synced zones). */
    hrZoneBoundaries: doublePrecision('hr_zone_boundaries').array(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.source, t.validFrom] }),
    check('user_thresholds_source_check', sql`${t.source} in (${inList(thresholdSources)})`),
    check(
      'user_thresholds_heart_rate_check',
      sql`${t.hrMax} between 60 and 250 and ${t.hrRest} between 20 and 150 and ${t.lthr} between 60 and 250`,
    ),
    check(
      'user_thresholds_speed_check',
      sql`${t.thresholdSpeedMps} between 0.5 and 10 and ${t.cssMps} between 0.2 and 3`,
    ),
    check(
      'user_thresholds_hr_zones_check',
      sql`array_ndims(${t.hrZoneBoundaries}) = 1 and cardinality(${t.hrZoneBoundaries}) = 4
          and array_position(${t.hrZoneBoundaries}, null) is null
          and ${t.hrZoneBoundaries}[1] >= 30 and ${t.hrZoneBoundaries}[4] <= 250
          and ${t.hrZoneBoundaries}[1] < ${t.hrZoneBoundaries}[2]
          and ${t.hrZoneBoundaries}[2] < ${t.hrZoneBoundaries}[3]
          and ${t.hrZoneBoundaries}[3] < ${t.hrZoneBoundaries}[4]`,
    ),
  ],
);

/**
 * An activity's load on the TSS-equivalent scale (ADR-0006), computed on ingest and recomputed when its inputs change.
 * A null load means no method applies ("no load", not zero). The input columns tell a stale row: the activity's
 * version, its stream revision and the thresholds the value used.
 */
export const activityLoad = app.table(
  'activity_load',
  {
    activityId: uuid('activity_id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    loadValue: doublePrecision('load_value'),
    method: text('method', { enum: loadMethods }),
    intensityFactor: doublePrecision('intensity_factor'),
    isEstimate: boolean('is_estimate').notNull().default(false),
    peakHr5s: doublePrecision('peak_hr_5s'),
    activityVersion: bigint('activity_version', { mode: 'number' }).notNull(),
    streamRevision: uuid('stream_revision'),
    /** The activity's local start day at the last computation, so a moved or deleted activity marks its old day. */
    localDate: date('local_date', { mode: 'string' }),
    /** The thresholds the value used, as canonical JSON. */
    thresholdsVersion: text('thresholds_version').notNull(),
    computedAt: timestamptz('computed_at').notNull().defaultNow(),
  },
  (t) => [
    // The activity of the same user: a foreign key alone is checked without row-level security.
    foreignKey({ columns: [t.activityId, t.userId], foreignColumns: [activities.id, activities.userId] }).onDelete(
      'cascade',
    ),
    check('activity_load_method_check', sql`${t.method} in (${inList(loadMethods)})`),
    check(
      'activity_load_value_check',
      sql`(${t.loadValue} is null) = (${t.method} is null) and (${t.loadValue} is null) = (${t.intensityFactor} is null)
          and ${t.loadValue} >= 0 and ${t.intensityFactor} >= 0`,
    ),
    check('activity_load_thresholds_version_check', sql`length(${t.thresholdsVersion}) <= 1000`),
  ],
);

/**
 * A strength workout's load (task 2.12, ADR-0006 → Strength sessions): sRPE mapped to the TSS-equivalent scale, computed
 * when the workout is written and recomputed when its version changes. A null load means no method applies (no RPE or
 * still in progress). The row stays with a tombstoned workout so its old day is known; it goes with the purge.
 */
export const workoutLoad = app.table(
  'workout_load',
  {
    workoutId: uuid('workout_id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    loadValue: doublePrecision('load_value'),
    method: text('method', { enum: loadMethods }),
    intensityFactor: doublePrecision('intensity_factor'),
    workoutVersion: bigint('workout_version', { mode: 'number' }).notNull(),
    /** The user's load model at the last computation (#699); a row of another model (or none) is stale. */
    loadModel: text('load_model', { enum: loadModels }),
    /** The workout's local start day at the last computation, so a moved or deleted workout marks its old day. */
    localDate: date('local_date', { mode: 'string' }),
    computedAt: timestamptz('computed_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ columns: [t.workoutId, t.userId], foreignColumns: [workouts.id, workouts.userId] }).onDelete(
      'cascade',
    ),
    check('workout_load_method_check', sql`${t.method} in (${inList(loadMethods)})`),
    check('workout_load_load_model_check', sql`${t.loadModel} in (${inList(loadModels)})`),
    check(
      'workout_load_value_check',
      sql`(${t.loadValue} is null) = (${t.method} is null) and (${t.loadValue} is null) = (${t.intensityFactor} is null)
          and ${t.loadValue} >= 0 and ${t.intensityFactor} >= 0`,
    ),
  ],
);

/** A user's daily load with CTL, ATL and TSB (ADR-0006), derived from `activity_load` by the recompute job. */
export const dailyTrainingLoad = app.table(
  'daily_training_load',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    /** Local calendar day. */
    date: date('date', { mode: 'string' }).notNull(),
    load: doublePrecision('load').notNull(),
    ctl: doublePrecision('ctl').notNull(),
    atl: doublePrecision('atl').notNull(),
    tsb: doublePrecision('tsb').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.date] })],
);

/**
 * A pending recompute of a user's training load from `from_date` on, requested by every write that changes a load
 * (an activity, its stream, a threshold). The worker refreshes the stale activity loads and the daily series, then
 * removes the row unless a newer request (`requested_at`) arrived meanwhile.
 */
export const trainingLoadRecompute = app.table('training_load_recompute', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => profiles.userId, { onDelete: 'cascade' }),
  fromDate: date('from_date', { mode: 'string' }).notNull(),
  requestedAt: timestamptz('requested_at').notNull().defaultNow(),
});

/**
 * A user whose workout loads still need a one-off backfill (task 2.12): workouts logged before `workout_load` existed,
 * or written by an older API during the deploy. Only the strength-aware recompute job reads it, so an older worker
 * draining `training_load_recompute` cannot consume it. The job computes the missing loads, then removes the row.
 */
export const workoutLoadBackfill = app.table('workout_load_backfill', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => profiles.userId, { onDelete: 'cascade' }),
});

/**
 * A user whose stored loads and series must be rebuilt from the start because the way loads are computed changed (#699:
 * TRIMP^exp as the default, hrTSS for runs, `1/τ`). Only the recompute job that knows the new rules reads it, so an
 * older worker draining `training_load_recompute` during a deploy cannot consume it. The job recomputes every stale
 * load and the whole series, then removes the row; working it twice gives the same result.
 */
export const trainingLoadRebuild = app.table('training_load_rebuild', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => profiles.userId, { onDelete: 'cascade' }),
});
