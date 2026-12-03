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

// Training load (task 1.12b, ADR-0006, docs/plan/03-domain-model.md → Endurance). Row-level security and grants are
// hand-written SQL in supabase/migrations.

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const inList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

export const thresholdSources = ['auto', 'user'] as const;
export const loadMethods = ['hrtss', 'rtss', 'stss', 'srpe_if'] as const;

/**
 * A user's thresholds from `valid_from` on (ADR-0006 → Threshold auto-estimation). `user` rows are the user's
 * overrides, `auto` rows the worker's estimates. A null value is not set: on a given day each value comes from the
 * latest `user` row that sets it, else the latest `auto` row, and user values always win.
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
    activityVersion: bigint('activity_version', { mode: 'number' }).notNull(),
    streamRevision: uuid('stream_revision'),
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
