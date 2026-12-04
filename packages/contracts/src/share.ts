import * as z from 'zod';

import { ActivitySport } from './activity.js';

// Public share links and user-defined privacy zones (task 1.10a).

export const PRIVACY_ZONE_MIN_RADIUS_M = 100;
export const PRIVACY_ZONE_MAX_RADIUS_M = 5000;
export const PRIVACY_ZONE_MAX_PER_USER = 20;
export const PRIVACY_ZONE_MAX_LABEL_LENGTH = 80;

const isPrintable = (value: string) => value.isWellFormed() && !/\p{Cc}/u.test(value);
const zoneLabel = z.string().trim().min(1).max(PRIVACY_ZONE_MAX_LABEL_LENGTH).refine(isPrintable);
const latitude = z.number().min(-90).max(90);
const longitude = z.number().min(-180).max(180);
const radiusM = z.int().min(PRIVACY_ZONE_MIN_RADIUS_M).max(PRIVACY_ZONE_MAX_RADIUS_M);

/** A circular privacy zone around a sensitive location (home, work) excluded from shared routes. */
export const PrivacyZone = z
  .object({
    id: z.uuid(),
    label: z.string(),
    centerLat: z.number(),
    centerLng: z.number(),
    radiusM: z.int(),
    createdAt: z.iso.datetime({ offset: true }),
    updatedAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: 'PrivacyZone' });
export type PrivacyZone = z.output<typeof PrivacyZone>;

export const PrivacyZoneList = z
  .object({
    items: z.array(PrivacyZone),
  })
  .meta({ id: 'PrivacyZoneList' });
export type PrivacyZoneList = z.output<typeof PrivacyZoneList>;

export const PrivacyZoneCreate = z
  .strictObject({
    label: zoneLabel,
    centerLat: latitude,
    centerLng: longitude,
    radiusM,
  })
  .meta({ id: 'PrivacyZoneCreate' });
export type PrivacyZoneCreate = z.output<typeof PrivacyZoneCreate>;

export const PrivacyZoneUpdate = z
  .strictObject({
    label: zoneLabel.optional(),
    centerLat: latitude.optional(),
    centerLng: longitude.optional(),
    radiusM: radiusM.optional(),
  })
  .refine(
    (value) =>
      value.label !== undefined ||
      value.centerLat !== undefined ||
      value.centerLng !== undefined ||
      value.radiusM !== undefined,
    { message: 'at least one field must be set' },
  )
  .meta({ id: 'PrivacyZoneUpdate', override: { minProperties: 1 } });
export type PrivacyZoneUpdate = z.output<typeof PrivacyZoneUpdate>;

// Inline (no component id) so `typeArrayNullable` turns `.nullable()` into `type: ['object', 'null']` for Swift.
const routeBounds = z.object({
  minLat: z.number(),
  minLng: z.number(),
  maxLat: z.number(),
  maxLng: z.number(),
});

/** Explicit opt-in share settings. Both route and heart rate are hidden by default. */
export const ActivityShareUpdate = z
  .strictObject({
    includeRoute: z.boolean().default(false),
    includeHeartRate: z.boolean().default(false),
  })
  .meta({ id: 'ActivityShareUpdate' });
export type ActivityShareUpdate = z.output<typeof ActivityShareUpdate>;

/** Owner view of an activity's active public share link (`GET`/`PUT /v1/activities/{id}/share`). */
export const ActivityShare = z
  .object({
    activityId: z.uuid(),
    token: z.string(),
    includeRoute: z.boolean(),
    includeHeartRate: z.boolean(),
    createdAt: z.iso.datetime({ offset: true }),
    updatedAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: 'ActivityShare' });
export type ActivityShare = z.output<typeof ActivityShare>;

/**
 * Redacted route preview returned before publishing (`POST /v1/activities/{id}/share/preview`). Contains only
 * surviving segments and bounds derived strictly from them so preview map tiles never touch privacy zones.
 */
export const ActivitySharePreview = z
  .object({
    includeRoute: z.boolean(),
    includeHeartRate: z.boolean(),
    segmentPolylines: z.array(z.string()).meta({
      description: 'Precision-5 encoded polylines of surviving route segments outside all privacy zones',
    }),
    redactedBounds: routeBounds.nullable().meta({
      description: 'Bounding box derived strictly from surviving segment points, or null when hidden or empty',
    }),
    pointCount: z.int().min(0).meta({
      description: 'Total GPS route points evaluated (0 when route is hidden or absent)',
    }),
    redactedPointCount: z.int().min(0).meta({
      description: 'GPS route points removed by privacy zones or dropped as isolated single points',
    }),
  })
  .meta({ id: 'ActivitySharePreview' });
export type ActivitySharePreview = z.output<typeof ActivitySharePreview>;

/** One kilometre split on a public share; heart-rate fields are omitted unless `includeHeartRate` is true. */
export const PublicActivitySplit = z.object({
  index: z.int(),
  startS: z.number(),
  endS: z.number(),
  elapsedS: z.number(),
  movingS: z.number(),
  distanceM: z.number(),
  avgHeartRate: z.number().nullable().optional(),
  maxHeartRate: z.number().nullable().optional(),
});
export type PublicActivitySplit = z.output<typeof PublicActivitySplit>;

/** Redacted route segments and bounds on a public share (`includeRoute === true`). */
export const PublicShareRoute = z
  .object({
    segmentPolylines: z.array(z.string()),
    bounds: routeBounds.nullable(),
  })
  .meta({ id: 'PublicShareRoute' });
export type PublicShareRoute = z.output<typeof PublicShareRoute>;

/**
 * Strictly allowlisted public view of a shared activity (`GET /v1/shares/{token}`). Never includes private notes,
 * device metadata, external IDs, user/activity IDs, RPE or laps; omits heart rate unless opted in and omits route
 * unless opted in (freshly redacted against the owner's current privacy zones).
 */
export const PublicActivityShare = z
  .object({
    sport: ActivitySport,
    startedAt: z.iso.datetime({ offset: true }),
    timeZone: z.string(),
    durationS: z.number(),
    movingTimeS: z.number().nullable(),
    distanceM: z.number().nullable(),
    elevationGainM: z.number().nullable(),
    pace: z
      .object({
        unitM: z.number().meta({ description: 'Distance the pace refers to: 1000 (run, hike) or 100 (swim)' }),
        seconds: z.number(),
      })
      .nullable(),
    avgSpeedMps: z.number().nullable(),
    title: z.string().nullable(),
    description: z.string().nullable(),
    includeRoute: z.boolean(),
    includeHeartRate: z.boolean(),
    splits: z.array(PublicActivitySplit),
    avgHeartRate: z.number().nullable().optional(),
    maxHeartRate: z.number().nullable().optional(),
    route: PublicShareRoute.optional(),
  })
  .meta({ id: 'PublicActivityShare' });
export type PublicActivityShare = z.output<typeof PublicActivityShare>;
