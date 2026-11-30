import * as z from 'zod';

// Activities (task 1.1, 03-domain-model → Endurance). SI units throughout: seconds, metres, m/s, bpm, kcal.
// `ActivityData` is the synced entity `activity` (ADR-0004): the whole state a sync upsert sends and a pull returns.

export const activitySports = ['run', 'ride', 'hike', 'swim_pool', 'swim_open_water'] as const;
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
export const Activity = ActivitySummary.extend({ laps: z.array(ActivityLap) }).meta({ id: 'Activity' });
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
