import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  doublePrecision,
  foreignKey,
  index,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { profiles } from './account.js';
import { activities } from './activity.js';
import { app } from './app.js';

// VO2max (task 1.13). Device values and the server's estimates live in separate tables, so an estimate can never
// overwrite or replace a device value. Row-level security, grants and triggers are hand-written SQL in
// supabase/migrations.

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const inList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

export const vo2maxSources = ['apple_health'] as const;
export const vo2maxMethods = ['acsm_hrr'] as const;

/** VO2max values of a device (Apple Health), a synced entity (ADR-0004): one row per source sample. */
export const vo2maxReadings = app.table(
  'vo2max_readings',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    measuredAt: timestamptz('measured_at').notNull(),
    timeZone: text('time_zone').notNull(),
    /** ml/kg/min */
    value: doublePrecision('value').notNull(),
    source: text('source', { enum: vo2maxSources }).notNull(),
    /** The source's sample id (HealthKit UUID): one row per source and id, tombstones included. */
    externalId: text('external_id').notNull(),
    version: bigint('version', { mode: 'number' }).notNull().default(1),
    changeSeq: bigint('change_seq', { mode: 'number' }).notNull(),
    deletedAt: timestamptz('deleted_at'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('vo2max_readings_feed_idx').on(t.userId, t.changeSeq, t.id),
    index('vo2max_readings_purge_idx')
      .on(t.deletedAt)
      .where(sql`${t.deletedAt} is not null`),
    index('vo2max_readings_trend_idx').on(t.userId, t.measuredAt),
    uniqueIndex('vo2max_readings_external_id_key').on(t.userId, t.source, t.externalId),
    check('vo2max_readings_source_check', sql`${t.source} in (${inList(vo2maxSources)})`),
    check('vo2max_readings_value_check', sql`${t.value} between 10 and 100`),
    check('vo2max_readings_time_zone_check', sql`length(${t.timeZone}) between 1 and 64`),
    check('vo2max_readings_external_id_check', sql`length(${t.externalId}) between 1 and 200`),
  ],
);

/**
 * The server's VO2max estimate of an activity without a device value (packages/domain → estimateVo2max), refreshed
 * with the activity's load. No row: no estimate applies.
 */
export const vo2maxEstimates = app.table(
  'vo2max_estimates',
  {
    activityId: uuid('activity_id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    /** ml/kg/min */
    value: doublePrecision('value').notNull(),
    method: text('method', { enum: vo2maxMethods }).notNull(),
    activityVersion: bigint('activity_version', { mode: 'number' }).notNull(),
    computedAt: timestamptz('computed_at').notNull().defaultNow(),
  },
  (t) => [
    // The activity of the same user: a foreign key alone is checked without row-level security.
    foreignKey({ columns: [t.activityId, t.userId], foreignColumns: [activities.id, activities.userId] }).onDelete(
      'cascade',
    ),
    check('vo2max_estimates_method_check', sql`${t.method} in (${inList(vo2maxMethods)})`),
    check('vo2max_estimates_value_check', sql`${t.value} between 10 and 100`),
  ],
);
