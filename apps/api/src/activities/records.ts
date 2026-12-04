import { buffer } from 'node:stream/consumers';

import type { ActivitySport, ActivityStreams, HeartRateZoneDistribution, PersonalRecordList } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import {
  type ActivityRecordInput,
  type ActivityStream,
  computePersonalRecords,
  type DistanceBestEffort,
  heartRateZoneDistribution,
  STANDARD_EFFORT_DISTANCES,
} from '@enduva/domain';
import { type SQL, sql } from 'drizzle-orm';

import type { Storage } from '../storage/storage.js';
import { thresholdsOn } from '../training-load/thresholds.js';
import { openCurrentStream, parseStream } from './streams.js';

// Personal records and heart-rate zone distribution (task 1.11):
// - HR zones are computed strictly from the full stream in Storage (never from LTTB chart previews).
// - Personal records aggregate sport-agnostic full-stream `best_efforts` stored on `app.activity_streams` on ingest,
//   falling back to opening the full stream from Storage only for legacy pre-migration rows where `best_efforts` is null.

export interface HeartRateZoneStreamMeta {
  readonly channels: ActivityStreams['channels'];
}

/**
 * Computes the heart-rate zone distribution for a live activity strictly from its full stream in Storage and the
 * user's active HR thresholds on the activity's local date. Returns `undefined` when no HR channel exists, Storage is
 * not configured, the stream object is missing or transiently unreadable, or no usable HR duration is recorded.
 */
export async function loadHeartRateZones(
  tx: Transaction,
  storage: Storage | undefined,
  activity: { readonly id: string; readonly localDate: string; readonly maxHeartRate: number | null },
  streams: HeartRateZoneStreamMeta | undefined,
): Promise<HeartRateZoneDistribution | undefined> {
  if (streams === undefined || !streams.channels.includes('heartRate') || storage === undefined) return undefined;

  let hrStream: ActivityStream | undefined;
  try {
    const body = await openCurrentStream(tx, storage, activity.id);
    if (body !== undefined) hrStream = parseStream(await buffer(body)) as ActivityStream;
  } catch {
    // Omit HR zones on a transient Storage error rather than failing activity detail reads or fabricating from preview.
    return undefined;
  }

  if (hrStream === undefined) return undefined;

  const thresholds = await thresholdsOn(tx, activity.localDate);
  const distribution = heartRateZoneDistribution(hrStream, {
    hrMax: thresholds.hrMax,
    hrRest: thresholds.hrRest,
    isHrMaxEstimated: thresholds.estimated?.includes('hrMax'),
    isHrRestEstimated: thresholds.estimated?.includes('hrRest'),
    maxHeartRateFallback: activity.maxHeartRate,
  });

  return distribution === null ? undefined : { ...distribution, zones: [...distribution.zones] };
}

function isStoredBestEffort(entry: unknown): entry is DistanceBestEffort {
  if (typeof entry !== 'object' || entry === null) return false;
  const candidate = entry as Record<string, unknown>;
  return (
    typeof candidate['distanceM'] === 'number' &&
    typeof candidate['elapsedS'] === 'number' &&
    typeof candidate['startS'] === 'number' &&
    typeof candidate['endS'] === 'number'
  );
}

type RecordActivityRow = {
  readonly id: string;
  readonly sport: ActivitySport;
  readonly started_at: string;
  readonly title: string | null;
  readonly duration_s: number;
  readonly distance_m: number | null;
  readonly elevation_gain_m: number | null;
  readonly has_stream: boolean;
  readonly best_efforts: readonly unknown[] | null;
};

/**
 * Computes the signed-in user's personal records across all live activities (optionally filtered to one `sport`),
 * honoring RLS and excluding deleted activities. Uses stored full-stream `best_efforts` from `app.activity_streams`;
 * for legacy pre-migration stream rows (`best_efforts IS NULL`), loads the full stream from Storage when available.
 */
export async function listPersonalRecords(
  tx: Transaction,
  storage: Storage | undefined,
  sport?: ActivitySport,
): Promise<PersonalRecordList> {
  const conditions: SQL[] = [sql`a.deleted_at is null`];
  if (sport !== undefined) conditions.push(sql`a.sport = ${sport}`);

  const { rows } = await tx.execute<RecordActivityRow>(
    sql`select a.id, a.sport, to_jsonb(a.started_at) #>> '{}' as started_at, a.title,
               a.duration_s, a.distance_m, a.elevation_gain_m,
               s.activity_id is not null as has_stream,
               s.best_efforts
        from app.activities a
        left join app.activity_streams s on s.activity_id = a.id
        where a.user_id = app.current_user_id() and ${sql.join(conditions, sql` and `)}
        order by a.started_at asc, a.id asc`,
  );

  const inputs: ActivityRecordInput[] = [];
  for (const row of rows) {
    let bestEfforts: DistanceBestEffort[] | undefined;
    let stream: ActivityStream | undefined;

    if (row.best_efforts !== null) {
      bestEfforts = row.best_efforts.filter(isStoredBestEffort);
    } else if (row.has_stream && storage !== undefined && STANDARD_EFFORT_DISTANCES[row.sport].length > 0) {
      try {
        const body = await openCurrentStream(tx, storage, row.id);
        if (body !== undefined) stream = parseStream(await buffer(body)) as ActivityStream;
      } catch {
        // Legacy row whose full stream cannot be read right now: omit stream best efforts rather than using LTTB.
      }
    }

    inputs.push({
      id: row.id,
      sport: row.sport,
      startedAt: row.started_at,
      title: row.title,
      durationS: row.duration_s,
      distanceM: row.distance_m,
      elevationGainM: row.elevation_gain_m,
      ...(bestEfforts !== undefined ? { bestEfforts } : {}),
      ...(stream !== undefined ? { stream } : {}),
    });
  }

  return { records: computePersonalRecords(inputs) };
}
