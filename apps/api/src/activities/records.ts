import { buffer } from 'node:stream/consumers';

import type { ActivitySport, ActivityStreams, HeartRateZoneDistribution, PersonalRecordList } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import {
  type ActivityRecordInput,
  type ActivityStream,
  computePersonalRecords,
  heartRateZoneDistribution,
  RECORDING_GAP_S,
} from '@enduva/domain';
import { type SQL, sql } from 'drizzle-orm';

import type { Storage } from '../storage/storage.js';
import { thresholdsOn } from '../training-load/thresholds.js';
import { openCurrentStream, parseStream } from './streams.js';

// Personal records and heart-rate zone distribution (task 1.11), derived on read from the existing `activities`,
// `activity_streams`, `user_thresholds` and `profiles` tables with no extra schema or migration.

export interface HeartRateZoneStreamMeta {
  readonly duration_s: number;
  readonly channels: ActivityStreams['channels'];
  readonly preview: ActivityStreams['preview'];
}

/**
 * Computes the heart-rate zone distribution for a live activity from its full stream in Storage (falling back to the
 * stored HR preview if Storage is unavailable or not configured) and the user's active HR thresholds on the activity's
 * local date. Returns `undefined` when no usable HR time series is present.
 */
export async function loadHeartRateZones(
  tx: Transaction,
  storage: Storage | undefined,
  activity: { readonly id: string; readonly localDate: string; readonly maxHeartRate: number | null },
  streams: HeartRateZoneStreamMeta | undefined,
): Promise<HeartRateZoneDistribution | undefined> {
  if (streams === undefined || !streams.channels.includes('heartRate')) return undefined;

  let hrStream: ActivityStream | undefined;
  let maxGapS: number | undefined;

  if (storage !== undefined) {
    try {
      const body = await openCurrentStream(tx, storage, activity.id);
      if (body !== undefined) hrStream = parseStream(await buffer(body)) as ActivityStream;
    } catch {
      // A transient Storage error degrades gracefully to the preview instead of failing activity detail reads.
    }
  }

  if (hrStream === undefined) {
    const previewHr = streams.preview['heartRate'];
    if (previewHr !== undefined && previewHr.time.length >= 2 && previewHr.values.length === previewHr.time.length) {
      hrStream = { time: previewHr.time, heartRate: previewHr.values };
      const avgStep = streams.duration_s / previewHr.time.length;
      maxGapS = Math.max(RECORDING_GAP_S, avgStep * 2);
    }
  }

  if (hrStream === undefined) return undefined;

  const thresholds = await thresholdsOn(tx, activity.localDate);
  const distribution = heartRateZoneDistribution(hrStream, {
    hrMax: thresholds.hrMax,
    hrRest: thresholds.hrRest,
    isHrMaxEstimated: thresholds.estimated?.includes('hrMax'),
    isHrRestEstimated: thresholds.estimated?.includes('hrRest'),
    maxHeartRateFallback: activity.maxHeartRate,
    maxGapS,
  });

  return distribution === null ? undefined : { ...distribution, zones: [...distribution.zones] };
}

interface DistancePreview {
  readonly time: readonly number[];
  readonly values: readonly number[];
}

interface SplitPoint {
  readonly startS: number;
  readonly endS: number;
  readonly distanceM: number;
}

/**
 * Builds a cumulative-distance `ActivityStream` from stored stream metadata (`preview.distance`, or 1 km `splits` for
 * GPS-only streams without a device distance column).
 */
export function distanceStreamFromStored(
  distancePreview: DistancePreview | null,
  splits: readonly SplitPoint[] | null,
): ActivityStream | undefined {
  if (
    distancePreview !== null &&
    distancePreview.time.length >= 2 &&
    distancePreview.values.length === distancePreview.time.length
  ) {
    return { time: distancePreview.time, distance: distancePreview.values };
  }

  if (splits !== null && splits.length > 0) {
    const time: number[] = [];
    const distance: number[] = [];
    let totalM = 0;
    for (const split of splits) {
      if (time.length === 0) {
        time.push(split.startS);
        distance.push(0);
      }
      totalM += Math.max(0, split.distanceM);
      if (split.endS > time.at(-1)!) {
        time.push(split.endS);
        distance.push(totalM);
      }
    }
    if (time.length >= 2) return { time, distance };
  }

  return undefined;
}

type RecordActivityRow = {
  readonly id: string;
  readonly sport: ActivitySport;
  readonly started_at: string;
  readonly title: string | null;
  readonly duration_s: number;
  readonly distance_m: number | null;
  readonly elevation_gain_m: number | null;
  readonly distance_preview: DistancePreview | null;
  readonly splits: readonly SplitPoint[] | null;
};

/**
 * Computes the signed-in user's personal records across all live activities (optionally filtered to one `sport`),
 * honoring RLS and excluding deleted activities.
 */
export async function listPersonalRecords(tx: Transaction, sport?: ActivitySport): Promise<PersonalRecordList> {
  const conditions: SQL[] = [sql`a.deleted_at is null`];
  if (sport !== undefined) conditions.push(sql`a.sport = ${sport}`);

  const { rows } = await tx.execute<RecordActivityRow>(
    sql`select a.id, a.sport, to_jsonb(a.started_at) #>> '{}' as started_at, a.title,
               a.duration_s, a.distance_m, a.elevation_gain_m,
               s.preview -> 'distance' as distance_preview,
               case when s.preview ? 'distance' then null else s.splits end as splits
        from app.activities a
        left join app.activity_streams s on s.activity_id = a.id
        where a.user_id = app.current_user_id() and ${sql.join(conditions, sql` and `)}
        order by a.started_at asc, a.id asc`,
  );

  const inputs: ActivityRecordInput[] = rows.map((row) => ({
    id: row.id,
    sport: row.sport,
    startedAt: row.started_at,
    title: row.title,
    durationS: row.duration_s,
    distanceM: row.distance_m,
    elevationGainM: row.elevation_gain_m,
    stream: distanceStreamFromStored(row.distance_preview, row.splits),
  }));

  return { records: computePersonalRecords(inputs) };
}
