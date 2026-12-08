import { sql } from 'drizzle-orm';
import { bigint, check, doublePrecision, index, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { profiles } from './account.js';
import { app } from './app.js';

// Body metrics (task 3.3b): weight, body fat and body measurements, a synced entity (ADR-0004), entered by hand or
// imported from HealthKit by the iPhone. VO2max has its own table (task 1.13). Row-level security, grants and triggers
// are hand-written SQL in supabase/migrations.

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const inList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

/** Circumferences, in cm. */
export const bodyMeasurementKinds = ['waist', 'hip', 'chest', 'neck', 'upper_arm', 'thigh'] as const;
/** What a value is: `weight` in kg, `body_fat` in percent, a measurement in cm. */
export const bodyMetricKinds = ['weight', 'body_fat', ...bodyMeasurementKinds] as const;
export const bodyMetricSources = ['manual', 'healthkit'] as const;

/**
 * One measured value. A HealthKit sample is stored once: `(source, lower(external_id))` is unique, tombstones included.
 */
export const bodyMetrics = app.table(
  'body_metrics',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    kind: text('kind', { enum: bodyMetricKinds }).notNull(),
    value: doublePrecision('value').notNull(),
    measuredAt: timestamptz('measured_at').notNull(),
    /** IANA time zone of the measurement: the trend groups by its local day. */
    timeZone: text('time_zone').notNull(),
    source: text('source', { enum: bodyMetricSources }).notNull(),
    /** The HealthKit sample UUID; null for a manual value. */
    externalId: text('external_id'),
    version: bigint('version', { mode: 'number' }).notNull().default(1),
    changeSeq: bigint('change_seq', { mode: 'number' }).notNull(),
    deletedAt: timestamptz('deleted_at'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('body_metrics_feed_idx').on(t.userId, t.changeSeq, t.id),
    index('body_metrics_purge_idx')
      .on(t.deletedAt)
      .where(sql`${t.deletedAt} is not null`),
    index('body_metrics_trend_idx').on(t.userId, t.kind, t.measuredAt),
    // Case-insensitive: older HealthKit sample ids may be stored in upper case, new ones come in lower case.
    uniqueIndex('body_metrics_external_id_key').on(t.userId, t.source, sql`lower(${t.externalId})`),
    check('body_metrics_kind_check', sql`${t.kind} in (${inList(bodyMetricKinds)})`),
    check(
      'body_metrics_value_check',
      sql`case ${t.kind} when 'weight' then ${t.value} between 20 and 400
        when 'body_fat' then ${t.value} between 1 and 75 else ${t.value} between 10 and 300 end`,
    ),
    check('body_metrics_time_zone_check', sql`length(${t.timeZone}) between 1 and 64`),
    check('body_metrics_source_check', sql`${t.source} in (${inList(bodyMetricSources)})`),
    check(
      'body_metrics_external_id_check',
      sql`(${t.source} = 'healthkit') = (${t.externalId} is not null) and length(${t.externalId}) between 1 and 200`,
    ),
  ],
);
