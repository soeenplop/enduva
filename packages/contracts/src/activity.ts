import * as z from 'zod';

import { loadModelResponse } from './training-load.js';

// Activities (task 1.1, 03-domain-model → Endurance). SI units throughout: seconds, metres, m/s, bpm, kcal.
// `ActivityData` is the synced entity `activity` (ADR-0004): the whole state a sync upsert sends and a pull returns.

export const activitySports = ['run', 'ride', 'hike', 'swim_pool', 'swim_open_water', 'other'] as const;
export const ActivitySport = z.enum(activitySports).meta({ id: 'ActivitySport' });
export type ActivitySport = z.output<typeof ActivitySport>;

export const activitySources = ['healthkit', 'fit', 'gpx', 'tcx', 'manual'] as const;
export const ActivitySource = z.enum(activitySources).meta({ id: 'ActivitySource' });
export type ActivitySource = z.output<typeof ActivitySource>;

export const ActivityLapKind = z.enum(['device_lap', 'auto_km', 'pool_length']).meta({ id: 'ActivityLapKind' });

/** Most laps per activity: a 25 km swim in a 25 m pool, so the largest activity fits a push (ADR-0003 → Limits). */
export const ACTIVITY_MAX_LAPS = 1000;

const seconds = z.number().min(0).max(1e7);
const metres = z.number().min(0).max(1e8);
const speed = z.number().min(0).max(1000);
const heartRate = z.number().min(0).max(300);
const text = (max: number) => z.string().min(1).max(max);
/**
 * A nullable field that may also be left out: absent means `null` (ADR-0003 → The activity payload on the wire). The
 * generated Swift client omits `nil` properties (#127). Responses always carry the key.
 */
const orNull = <T extends z.ZodType>(schema: T) => schema.nullable().default(null);

export const ActivityLap = z
  .strictObject({
    index: z.int().min(0).max(ACTIVITY_MAX_LAPS),
    kind: ActivityLapKind,
    startOffsetS: seconds.meta({ description: 'Seconds since the activity start' }),
    durationS: seconds,
    distanceM: orNull(metres),
    avgHeartRate: orNull(heartRate),
    avgSpeedMps: orNull(speed),
  })
  // No component id: as one, it would be rendered twice (request and response form) for the Swift generator.
  .meta({ description: 'A device lap, an automatic kilometre split or a pool length' });
export type ActivityLap = z.output<typeof ActivityLap>;

/**
 * An activity's own fields, as a sync upsert sends them (all of them: an upsert replaces the whole state) and a pull
 * returns them. Streams are not part of it (ADR-0003). Unknown fields are refused.
 */
export const ActivityData = z
  // An absent nullable field is `null`, so the payload stays the whole state (ADR-0004). A field added in a later
  // version must instead keep its stored value when absent, so older clients' queued edits don't clear it
  // (ADR-0003 → Evolving the payload). Unknown fields are refused: the server learns a field before clients send it.
  .strictObject({
    sport: ActivitySport,
    subType: orNull(z.string().regex(/^[a-z][a-z0-9_]{0,31}$/)).meta({
      description: 'Variant of the sport, e.g. `indoor`, `trail`',
    }),
    startedAt: z.iso.datetime({ offset: true }),
    timeZone: text(64).meta({ description: 'IANA time zone the activity took place in', example: 'Europe/Berlin' }),
    durationS: seconds.meta({ description: 'Elapsed time, pauses included' }),
    movingTimeS: orNull(seconds),
    distanceM: orNull(metres),
    elevationGainM: orNull(metres),
    avgHeartRate: orNull(heartRate),
    maxHeartRate: orNull(heartRate),
    avgSpeedMps: orNull(speed),
    maxSpeedMps: orNull(speed),
    avgCadence: orNull(z.number().min(0).max(1000)),
    energyKcal: orNull(z.number().min(0).max(1e5)),
    rpe: orNull(z.int().min(1).max(10)),
    title: orNull(text(200)),
    description: orNull(text(4000)),
    privateNotes: orNull(text(4000)),
    source: ActivitySource,
    externalId: orNull(text(200)).meta({
      description: 'The source’s own id (HealthKit UUID): one activity per source and id',
    }),
    device: orNull(text(200)),
    laps: z.array(ActivityLap).max(ACTIVITY_MAX_LAPS),
  })
  .meta({ id: 'ActivityData' });
export type ActivityData = z.output<typeof ActivityData>;

// REST (`/v1/activities`): the web's view of the same rows. Edits bump the synced version, so a device's queued edit
// against the old version becomes a conflict (ADR-0004).

const activityFields = ActivityData.omit({ laps: true }).shape;

/** One activity in the list: its own fields without laps, plus server fields and derived values. */
export const ActivitySummary = z
  .object({
    id: z.uuid(),
    version: z.int().min(1),
    ...activityFields,
    pace: z
      .object({
        unitM: z.number().meta({ description: 'Distance the pace refers to: 1000 (run, hike) or 100 (swim)' }),
        seconds: z.number(),
      })
      .nullable()
      .meta({ description: 'Average pace from the average speed, or distance over moving time. Null for rides' }),
    createdAt: z.iso.datetime({ offset: true }),
    updatedAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: 'ActivitySummary' });
export type ActivitySummary = z.output<typeof ActivitySummary>;

/** `GET /v1/activities/{id}`. */
export const Activity = ActivitySummary.extend({
  laps: z.array(ActivityLap),
  /** Absent without a stream (optional, not nullable: the Swift generator drops a nullable `$ref`). */
  get streams() {
    return ActivityStreams.optional();
  },
  /** Absent without heart-rate stream data (optional, not nullable: the Swift generator drops a nullable `$ref`). */
  get heartRateZones() {
    return HeartRateZoneDistribution.optional();
  },
  /** Per-activity training load transparency (#699): method, value, unit scale, estimate flag and thresholds used. */
  get trainingLoad() {
    return ActivityTrainingLoad.optional();
  },
}).meta({ id: 'Activity' });
export type Activity = z.output<typeof Activity>;

export const ACTIVITY_LIST_DEFAULT_LIMIT = 50;
export const ACTIVITY_LIST_MAX_LIMIT = 200;

export const ActivityListQuery = z.strictObject({
  sport: ActivitySport.optional(),
  from: z.iso.datetime({ offset: true }).optional().meta({ description: 'Started at or after (inclusive)' }),
  to: z.iso.datetime({ offset: true }).optional().meta({ description: 'Started before (exclusive)' }),
  cursor: z.string().min(1).max(512).optional().meta({ description: 'Opaque `nextCursor` of the previous page' }),
  limit: z.coerce.number().int().min(1).max(ACTIVITY_LIST_MAX_LIMIT).optional(),
});
export type ActivityListQuery = z.output<typeof ActivityListQuery>;

export const ActivityList = z
  .object({
    items: z.array(ActivitySummary).meta({ description: 'Newest first' }),
    nextCursor: z.string().nullable(),
  })
  .meta({ id: 'ActivityList' });
export type ActivityList = z.output<typeof ActivityList>;

/**
 * `GET /v1/activities/index`: the least needed to find an activity to delete or a share link to revoke, which stay
 * possible after the `health_data` consent is withdrawn (02-architecture: export and deletion stay available).
 */
export const ACTIVITY_INDEX_MAX_LIMIT = 200;
export const ActivityIndexQuery = z.strictObject({
  offset: z.coerce.number().int().min(0).max(100_000).optional(),
  limit: z.coerce.number().int().min(1).max(ACTIVITY_INDEX_MAX_LIMIT).optional(),
});
export type ActivityIndexQuery = z.output<typeof ActivityIndexQuery>;

export const ActivityIndexItem = z
  .object({
    id: z.uuid(),
    startedAt: z.iso.datetime({ offset: true }),
    shared: z.boolean().meta({ description: 'Whether the activity has a public share link' }),
  })
  .meta({ id: 'ActivityIndexItem' });
export type ActivityIndexItem = z.output<typeof ActivityIndexItem>;

export const ActivityIndex = z
  .object({ items: z.array(ActivityIndexItem).meta({ description: 'Newest first' }), nextOffset: z.int().nullable() })
  .meta({ id: 'ActivityIndex' });
export type ActivityIndex = z.output<typeof ActivityIndex>;

/** `PATCH /v1/activities/{id}`: the user-editable metadata. A missing field stays, `null` clears it. */
// Spelled out instead of `ActivityData.pick(…).partial()`: the payload's absent-means-null defaults would turn a
// missing field into a cleared one, while a PATCH keeps what it leaves out.
export const ActivityUpdate = z
  .strictObject({
    sport: ActivitySport.optional(),
    subType: ActivityData.shape.subType.unwrap().optional(),
    title: ActivityData.shape.title.unwrap().optional(),
    description: ActivityData.shape.description.unwrap().optional(),
    privateNotes: ActivityData.shape.privateNotes.unwrap().optional(),
    rpe: ActivityData.shape.rpe.unwrap().optional(),
  })
  .meta({ id: 'ActivityUpdate' });
export type ActivityUpdate = z.output<typeof ActivityUpdate>;

// Streams (ADR-0003). The full stream is uploaded and downloaded as gzip JSON; the detail carries its derived data.

export const STREAM_FORMAT = 'enduva-stream-1';
export const STREAM_MAX_SAMPLES = 100_000;
/** Upload body (gzip) and decompressed JSON limits in bytes. */
export const STREAM_MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
export const STREAM_MAX_JSON_BYTES = 32 * 1024 * 1024;

const column = (value: z.ZodNumber) => z.array(value.nullable()).max(STREAM_MAX_SAMPLES).optional();
const nonNegative = z.number().min(0).max(1e9);

/**
 * The full stream file, as `packages/domain`'s `ActivityStream` with a format marker: parallel columns as long as
 * `time`, `null` for a missing sample, an absent column for a missing sensor. SI units.
 */
export const ActivityStreamFile = z.strictObject({
  format: z.literal(STREAM_FORMAT),
  time: z.array(z.number().min(0).max(1e7)).min(1).max(STREAM_MAX_SAMPLES),
  lat: column(z.number().min(-90).max(90)),
  lng: column(z.number().min(-180).max(180)),
  altitude: column(z.number().min(-1000).max(10_000)),
  distance: column(nonNegative),
  heartRate: column(z.number().min(0).max(300)),
  speed: column(nonNegative),
  cadence: column(nonNegative),
  power: column(nonNegative),
});
export type ActivityStreamFile = z.output<typeof ActivityStreamFile>;

export const streamChannels = ['lat', 'lng', 'altitude', 'distance', 'heartRate', 'speed', 'cadence', 'power'] as const;
export type StreamChannel = (typeof streamChannels)[number];

export const ActivitySplit = z.object({
  index: z.int(),
  startS: z.number(),
  endS: z.number(),
  elapsedS: z.number(),
  movingS: z.number(),
  distanceM: z.number(),
  avgHeartRate: z.number().nullable(),
  maxHeartRate: z.number().nullable(),
});

/** What the detail needs from the stream: sizes, chart series, the route and 1 km splits. */
export const ActivityStreams = z
  .object({
    sampleCount: z.int(),
    durationS: z.number(),
    channels: z.array(z.enum(streamChannels)),
    preview: z
      .record(z.string(), z.object({ time: z.array(z.number()), values: z.array(z.number()) }))
      .meta({ description: 'Per channel, downsampled (LTTB) to at most 500 points, with its own time axis' }),
    routePolyline: z
      .string()
      .nullable()
      .meta({ description: 'Encoded polyline (precision 5) of at most 2,500 route points' }),
    splits: z.array(ActivitySplit),
    updatedAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: 'ActivityStreams' });
export type ActivityStreams = z.output<typeof ActivityStreams>;

// Heart-rate zone distribution, training-load transparency and personal records (task 1.11, #699).

export const ActivityLoadThreshold = z
  .object({
    key: z.string().meta({
      description: 'Threshold key: `hrMax`, `hrRest`, `lthr`, `thresholdSpeedMps` or `cssMps`',
    }),
    value: z.number().meta({ description: 'Threshold value in SI units (bpm or m/s)' }),
    isEstimate: z.boolean().meta({ description: 'True when auto-estimated or defaulted rather than user-set' }),
  })
  .meta({ id: 'ActivityLoadThreshold' });
export type ActivityLoadThreshold = z.output<typeof ActivityLoadThreshold>;

export const ActivityTrainingLoad = z
  .object({
    model: loadModelResponse,
    value: z.number().min(0).nullable().meta({ description: 'Session load on `model`, or null when unscored' }),
    method: z.string().nullable().meta({
      description: 'Method used: `trimp`, `hrtss`, `rtss`, `stss` or `srpe_if`; null when unscored',
    }),
    intensityFactor: z.number().min(0).nullable(),
    isEstimate: z.boolean().meta({
      description: 'True when an estimated threshold, default resting HR or summary average went into `value`',
    }),
    thresholds: z.array(ActivityLoadThreshold).meta({
      description: 'Thresholds that determined `value` (empty for `srpe_if` or when unscored)',
    }),
  })
  .meta({ id: 'ActivityTrainingLoad' });
export type ActivityTrainingLoad = z.output<typeof ActivityTrainingLoad>;

export const heartRateZoneBases = ['custom', 'hr_reserve', 'max_hr', 'observed_max_hr'] as const;
export const HeartRateZoneBasis = z.enum(heartRateZoneBases).meta({ id: 'HeartRateZoneBasis' });
export type HeartRateZoneBasis = z.output<typeof HeartRateZoneBasis>;

export const HeartRateZone = z
  .object({
    zone: z.int().min(1).max(10),
    minBpm: z.number().nullable().meta({ description: 'Inclusive lower bound in bpm, or null for zone 1' }),
    maxBpm: z.number().nullable().meta({ description: 'Exclusive upper bound in bpm, or null for the top zone' }),
    seconds: z.number().min(0),
    share: z.number().min(0).max(1),
  })
  .meta({ id: 'HeartRateZone' });
export type HeartRateZone = z.output<typeof HeartRateZone>;

export const HeartRateZoneDistribution = z
  .object({
    basis: HeartRateZoneBasis,
    isEstimate: z.boolean().meta({ description: 'True when any threshold used for the boundaries was estimated' }),
    hrMax: z.number(),
    hrRest: z.number().nullable(),
    totalSeconds: z.number().min(0),
    zones: z.array(HeartRateZone),
  })
  .meta({ id: 'HeartRateZoneDistribution' });
export type HeartRateZoneDistribution = z.output<typeof HeartRateZoneDistribution>;

export const personalRecordCategories = [
  'best_1k',
  'best_5k',
  'best_10k',
  'best_half_marathon',
  'best_marathon',
  'best_20k',
  'best_40k',
  'best_400m',
  'best_1000m',
  'longest_distance',
  'longest_duration',
  'highest_elevation_gain',
] as const;
export const PersonalRecordCategory = z.enum(personalRecordCategories).meta({ id: 'PersonalRecordCategory' });
export type PersonalRecordCategory = z.output<typeof PersonalRecordCategory>;

export const personalRecordUnits = ['seconds', 'metres'] as const;
export const PersonalRecordUnit = z.enum(personalRecordUnits).meta({ id: 'PersonalRecordUnit' });
export type PersonalRecordUnit = z.output<typeof PersonalRecordUnit>;

export const PersonalRecord = z
  .object({
    sport: ActivitySport,
    category: PersonalRecordCategory,
    unit: PersonalRecordUnit,
    value: z.number().meta({ description: 'Seconds for duration and best efforts, metres for distance and elevation' }),
    distanceM: z.number().nullable().meta({ description: 'Target distance in metres for distance best efforts' }),
    activityId: z.uuid(),
    activityTitle: z.string().nullable(),
    achievedAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: 'PersonalRecord' });
export type PersonalRecord = z.output<typeof PersonalRecord>;

export const PersonalRecordsQuery = z.strictObject({
  sport: ActivitySport.optional(),
});
export type PersonalRecordsQuery = z.output<typeof PersonalRecordsQuery>;

export const PersonalRecordList = z
  .object({
    records: z.array(PersonalRecord),
  })
  .meta({ id: 'PersonalRecordList' });
export type PersonalRecordList = z.output<typeof PersonalRecordList>;

/** Minimal comparison data. The tag also changes when the recording's stream is replaced. */
export const DuplicateRecording = z
  .object({
    id: z.uuid(),
    tag: z.string().min(1).max(80),
    sport: ActivitySport,
    source: ActivitySource,
    device: z.string().nullable(),
    startedAt: z.iso.datetime({ offset: true }),
    durationS: seconds,
    distanceM: metres,
    samples: z.int(),
    channels: z.int(),
    route: z.boolean(),
    laps: z.int(),
    metrics: z.int(),
  })
  .meta({ id: 'DuplicateRecording' });
export type DuplicateRecording = z.output<typeof DuplicateRecording>;
export const ActivityDuplicates = z
  .object({
    pairs: z.array(z.object({ recommended: DuplicateRecording, alternative: DuplicateRecording })),
    nextCursor: z.string().nullable(),
  })
  .meta({ id: 'ActivityDuplicates' });
export type ActivityDuplicates = z.output<typeof ActivityDuplicates>;
export const MergeActivities = z
  .strictObject({
    keepId: z.uuid(),
    keepTag: z.string().min(1).max(80),
    removeId: z.uuid(),
    removeTag: z.string().min(1).max(80),
  })
  .meta({ id: 'MergeActivities' });
export type MergeActivities = z.output<typeof MergeActivities>;

export const DuplicateQuery = ActivityListQuery.pick({ cursor: true });
