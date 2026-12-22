import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { profiles } from './account.js';
import { app } from './app.js';

// Activities (docs/plan/03-domain-model.md → Endurance, task 1.1). `activities` is a synced entity (ADR-0004);
// streams are stored per ADR-0003: the full stream as a Storage object, the derived data in `activity_streams`.
// Row-level security, grants and triggers are hand-written SQL in db/migrations.

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const inList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

export const activitySports = ['run', 'ride', 'hike', 'swim_pool', 'swim_open_water', 'other'] as const;
export const activitySources = ['healthkit', 'fit', 'gpx', 'tcx', 'manual'] as const;
/** Most laps an activity may have: a 50 km swim in a 25 m pool (ADR-0003). */
export const ACTIVITY_MAX_LAPS = 2000;

export const activities = app.table(
  'activities',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    sport: text('sport', { enum: activitySports }).notNull(),
    subType: text('sub_type'),
    startedAt: timestamptz('started_at').notNull(),
    timeZone: text('time_zone').notNull(),
    /** Elapsed time from start to end, pauses included. */
    durationS: doublePrecision('duration_s').notNull(),
    movingTimeS: doublePrecision('moving_time_s'),
    distanceM: doublePrecision('distance_m'),
    elevationGainM: doublePrecision('elevation_gain_m'),
    avgHeartRate: doublePrecision('avg_heart_rate'),
    maxHeartRate: doublePrecision('max_heart_rate'),
    avgSpeedMps: doublePrecision('avg_speed_mps'),
    maxSpeedMps: doublePrecision('max_speed_mps'),
    avgCadence: doublePrecision('avg_cadence'),
    energyKcal: doublePrecision('energy_kcal'),
    rpe: smallint('rpe'),
    title: text('title'),
    description: text('description'),
    privateNotes: text('private_notes'),
    source: text('source', { enum: activitySources }).notNull(),
    /** The source's own id (HealthKit UUID, file checksum): one activity per source and id, tombstones included. */
    externalId: text('external_id'),
    device: text('device'),
    /** Device laps, auto splits or pool lengths, validated by the API contract (ADR-0003 → Laps). */
    laps: jsonb('laps')
      .notNull()
      .default(sql`'[]'::jsonb`),
    version: bigint('version', { mode: 'number' }).notNull().default(1),
    changeSeq: bigint('change_seq', { mode: 'number' }).notNull(),
    deletedAt: timestamptz('deleted_at'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('activities_feed_idx').on(t.userId, t.changeSeq, t.id),
    index('activities_purge_idx')
      .on(t.deletedAt)
      .where(sql`${t.deletedAt} is not null`),
    index('activities_list_idx').on(t.userId, t.startedAt.desc(), t.id.desc()),
    uniqueIndex('activities_external_id_key')
      .on(t.userId, t.source, t.externalId)
      .where(sql`${t.externalId} is not null`),
    // The target of activity_streams' owner check.
    unique('activities_id_user_id_key').on(t.id, t.userId),
    check('activities_sport_check', sql`${t.sport} in (${inList(activitySports)})`),
    check('activities_source_check', sql`${t.source} in (${inList(activitySources)})`),
    check('activities_sub_type_check', sql`${t.subType} ~ '^[a-z][a-z0-9_]{0,31}$'`),
    check('activities_time_zone_check', sql`length(${t.timeZone}) between 1 and 64`),
    check(
      'activities_measures_check',
      sql`${t.durationS} >= 0 and ${t.movingTimeS} >= 0 and ${t.distanceM} >= 0 and ${t.elevationGainM} >= 0
          and ${t.avgSpeedMps} >= 0 and ${t.maxSpeedMps} >= 0 and ${t.avgCadence} >= 0 and ${t.energyKcal} >= 0`,
    ),
    check(
      'activities_heart_rate_check',
      sql`${t.avgHeartRate} between 0 and 300 and ${t.maxHeartRate} between 0 and 300`,
    ),
    check('activities_rpe_check', sql`${t.rpe} between 1 and 10`),
    check(
      'activities_text_check',
      sql`length(${t.title}) <= 200 and length(${t.description}) <= 4000 and length(${t.privateNotes}) <= 4000
          and length(${t.externalId}) between 1 and 200 and length(${t.device}) <= 200`,
    ),
    check(
      'activities_laps_check',
      sql`jsonb_typeof(${t.laps}) = 'array' and jsonb_array_length(${t.laps}) <= ${sql.raw(String(ACTIVITY_MAX_LAPS))}`,
    ),
  ],
);

/**
 * What the list and detail need from an activity's stream (ADR-0003): sizes, the chart preview, the route and the
 * splits. The full stream is the object `activity-streams/<user_id>/<activity_id>/<revision>.json.gz`. Not synced;
 * replaced on every upload, and gone with its activity.
 */
export const activityStreams = app.table(
  'activity_streams',
  {
    activityId: uuid('activity_id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    sampleCount: integer('sample_count').notNull(),
    durationS: doublePrecision('duration_s').notNull(),
    /** The stream's columns besides `time`, e.g. `{heartRate,lat,lng}`. */
    channels: text('channels').array().notNull(),
    /** Per channel `{ time: number[], values: number[] }`, downsampled with LTTB. */
    preview: jsonb('preview').notNull(),
    routePolyline: text('route_polyline'),
    splits: jsonb('splits')
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** Sport-agnostic full-stream best efforts for standard distances (`{ distanceM, elapsedS, startS, endS }[]`). */
    bestEfforts: jsonb('best_efforts'),
    /** Names the current object; every upload writes a new one (ADR-0003 → Revisions). */
    revision: uuid('revision').notNull().defaultRandom(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('activity_streams_activity_user_idx').on(t.activityId, t.userId),
    // The activity of the same user: a foreign key alone is checked without row-level security.
    foreignKey({ columns: [t.activityId, t.userId], foreignColumns: [activities.id, activities.userId] }).onDelete(
      'cascade',
    ),
    check('activity_streams_sample_count_check', sql`${t.sampleCount} between 1 and 100000`),
    check('activity_streams_duration_check', sql`${t.durationS} >= 0`),
    check('activity_streams_preview_check', sql`jsonb_typeof(${t.preview}) = 'object'`),
    check('activity_streams_splits_check', sql`jsonb_typeof(${t.splits}) = 'array'`),
    check(
      'activity_streams_best_efforts_check',
      sql`${t.bestEfforts} is null or jsonb_typeof(${t.bestEfforts}) = 'array'`,
    ),
  ],
);

// Each live effort belongs to one time bucket per radix level. See docs/personal-records.md.
export const activityBestEfforts = app.table(
  'activity_best_efforts',
  {
    activityId: uuid('activity_id').notNull(),
    userId: uuid('user_id').notNull(),
    level: smallint('level').notNull(),
    bucket: bigint('bucket', { mode: 'bigint' }).notNull(),
    startedAt: timestamptz('started_at').notNull(),
    /** The activity's sport (checked there), copied so the lookup index can start with it. */
    sport: text('sport', { enum: activitySports }).notNull(),
    distanceM: doublePrecision('distance_m').notNull(),
    elapsedS: doublePrecision('elapsed_s').notNull(),
  },
  (t) => [
    foreignKey({
      name: 'activity_best_efforts_stream_fk',
      columns: [t.activityId, t.userId],
      foreignColumns: [activityStreams.activityId, activityStreams.userId],
    }).onDelete('cascade'),
    primaryKey({ columns: [t.activityId, t.distanceM, t.level] }),
    index('activity_best_efforts_lookup_idx').on(
      t.userId,
      t.sport,
      t.distanceM,
      t.level,
      t.bucket,
      t.elapsedS,
      t.startedAt,
    ),
    check('activity_best_efforts_distance_check', sql`${t.distanceM} > 0`),
    check('activity_best_efforts_elapsed_check', sql`${t.elapsedS} > 0`),
  ],
);

export const activityImportStatuses = ['awaiting_upload', 'queued', 'parsing', 'done', 'failed'] as const;
export const activityImportFormats = ['fit', 'gpx', 'tcx'] as const;

/**
 * File imports (task 1.4a, ADR-0003 → File import): one row per uploaded FIT, GPX or TCX file, whose original is the
 * object `activity-files/<user_id>/<id>`. The worker parses it into an activity and records the outcome here.
 */
export const activityImports = app.table(
  'activity_imports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    status: text('status', { enum: activityImportStatuses }).notNull().default('awaiting_upload'),
    /** IANA time zone the client reported: the activity's, as files carry an offset at most. */
    timeZone: text('time_zone').notNull(),
    /** Sniffed from the content by the worker. */
    format: text('format', { enum: activityImportFormats }),
    /** Why it failed: a code of the `ActivityImportError` contract, never file content. */
    error: text('error'),
    /** The activity the file became, or the one it duplicates. No foreign key: the row outlives a purged activity. */
    activityId: uuid('activity_id'),
    /** The file was an activity imported before: `activity_id` names that one. */
    duplicate: boolean('duplicate').notNull().default(false),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('activity_imports_user_id_idx').on(t.userId, t.createdAt),
    check('activity_imports_status_check', sql`${t.status} in (${inList(activityImportStatuses)})`),
    check('activity_imports_format_check', sql`${t.format} in (${inList(activityImportFormats)})`),
    check('activity_imports_time_zone_check', sql`length(${t.timeZone}) between 1 and 64`),
    check(
      'activity_imports_outcome_check',
      sql`(${t.status} = 'failed') = (${t.error} is not null) and (${t.status} <> 'done' or ${t.activityId} is not null)`,
    ),
  ],
);
