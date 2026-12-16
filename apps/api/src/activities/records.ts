import { buffer } from 'node:stream/consumers';

import type {
  ActivitySport,
  ActivityStreams,
  ActivityTrainingLoad,
  HeartRateZoneDistribution,
  PersonalRecordList,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import {
  type ActivityRecordInput,
  type ActivityStream,
  appliedLoadThresholds,
  computePersonalRecords,
  type DistanceBestEffort,
  heartRateZoneDistribution,
  type LoadMethod,
  type LoadSession,
  sessionLoad,
  STANDARD_EFFORT_DISTANCES,
} from '@enduva/domain';
import { type SQL, sql } from 'drizzle-orm';

import type { Storage } from '../storage/storage.js';
import { loadSettings, type ResolvedThresholds, thresholdsOn, thresholdsVersion } from '../training-load/thresholds.js';
import { openCurrentStream, parseStream } from './streams.js';

// Personal records and heart-rate zone distribution (task 1.11):
// - HR zones are computed strictly from the full stream in Storage (never from LTTB chart previews).
// - Personal records aggregate sport-agnostic full-stream `best_efforts` stored on `app.activity_streams` on ingest,
//   falling back to opening the full stream from Storage only for legacy pre-migration rows where `best_efforts` is null.

export interface HeartRateZoneStreamMeta {
  readonly channels: ActivityStreams['channels'];
  readonly revision?: string;
}

export interface ActivityLoadDetailInput {
  readonly id: string;
  readonly version: number;
  readonly sport: ActivitySport;
  readonly localDate: string;
  readonly durationS: number;
  readonly movingTimeS: number | null;
  readonly distanceM: number | null;
  readonly avgHeartRate: number | null;
  readonly maxHeartRate: number | null;
  readonly rpe: number | null;
}

type StoredActivityLoadRow = {
  readonly load_value: number | null;
  readonly method: LoadMethod | null;
  readonly intensity_factor: number | null;
  readonly is_estimate: boolean;
  readonly activity_version: number | string;
  readonly stream_revision: string | null;
  readonly thresholds_version: string;
};

async function readFullStream(
  tx: Transaction,
  storage: Storage | undefined,
  activityId: string,
): Promise<ActivityStream | undefined> {
  if (storage === undefined) return undefined;
  try {
    const body = await openCurrentStream(tx, storage, activityId);
    if (body !== undefined) return parseStream(await buffer(body)) as ActivityStream;
  } catch {
    // Omit stream-dependent derivations on a transient Storage error rather than failing activity detail reads.
  }
  return undefined;
}

function zonesFor(
  hrStream: ActivityStream | undefined,
  thresholds: ResolvedThresholds,
  maxHeartRateFallback: number | null,
): HeartRateZoneDistribution | undefined {
  if (hrStream === undefined) return undefined;
  const distribution = heartRateZoneDistribution(hrStream, {
    hrMax: thresholds.hrMax,
    hrRest: thresholds.hrRest,
    isHrMaxEstimated: thresholds.estimated?.includes('hrMax'),
    isHrRestEstimated: thresholds.estimated?.includes('hrRest'),
    maxHeartRateFallback,
    boundaries: thresholds.hrZoneBoundaries,
  });
  return distribution === null ? undefined : { ...distribution, zones: [...distribution.zones] };
}

function toLoadSession(activity: ActivityLoadDetailInput, stream?: ActivityStream): LoadSession {
  return {
    sport: activity.sport,
    durationS: activity.durationS,
    ...(activity.movingTimeS !== null ? { movingTimeS: activity.movingTimeS } : {}),
    ...(activity.distanceM !== null ? { distanceM: activity.distanceM } : {}),
    ...(activity.avgHeartRate !== null ? { avgHeartRate: activity.avgHeartRate } : {}),
    ...(activity.rpe !== null ? { rpe: activity.rpe } : {}),
    ...(stream !== undefined ? { stream } : {}),
  };
}

function parseStoredThresholdsVersion(raw: string): {
  readonly model?: string;
  readonly thresholds: ActivityTrainingLoad['thresholds'];
} {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const record = parsed as { model?: unknown; thresholds?: unknown };
      const entries = Array.isArray(record.thresholds)
        ? record.thresholds.flatMap((item): ActivityTrainingLoad['thresholds'] =>
            Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'number'
              ? [{ key: item[0], value: item[1], isEstimate: item[2] === true }]
              : [],
          )
        : [];
      return {
        ...(typeof record.model === 'string' ? { model: record.model } : {}),
        thresholds: entries,
      };
    }
  } catch {
    // Ignore malformed legacy fingerprints.
  }
  return { thresholds: [] };
}

/**
 * Computes the heart-rate zone distribution for a live activity strictly from its full stream in Storage and the
 * user's active HR thresholds (including custom zone boundaries) on the activity's local date.
 */
export async function loadHeartRateZones(
  tx: Transaction,
  storage: Storage | undefined,
  activity: { readonly id: string; readonly localDate: string; readonly maxHeartRate: number | null },
  streams: HeartRateZoneStreamMeta | undefined,
): Promise<HeartRateZoneDistribution | undefined> {
  if (streams === undefined || !streams.channels.includes('heartRate') || storage === undefined) return undefined;
  const hrStream = await readFullStream(tx, storage, activity.id);
  const thresholds = await thresholdsOn(tx, activity.localDate);
  return zonesFor(hrStream, thresholds, activity.maxHeartRate);
}

/**
 * Resolves both `heartRateZones` and `trainingLoad` for an activity detail response (#699), reading `thresholdsOn` and
 * the Storage stream object at most once. Uses `app.activity_load` when current, and recomputes on the fly when stale
 * (e.g. right after a model/threshold switch or an RPE edit on a streamed activity before the worker runs).
 */
export async function loadActivityDetailDerivations(
  tx: Transaction,
  storage: Storage | undefined,
  activity: ActivityLoadDetailInput,
  streams: (HeartRateZoneStreamMeta & { readonly revision: string }) | undefined,
): Promise<{
  readonly heartRateZones: HeartRateZoneDistribution | undefined;
  readonly trainingLoad: ActivityTrainingLoad;
}> {
  const thresholds = await thresholdsOn(tx, activity.localDate);
  const settings = await loadSettings(tx);
  const storedRes = await tx.execute<StoredActivityLoadRow>(
    sql`select load_value, method, intensity_factor, is_estimate, activity_version, stream_revision::text,
               thresholds_version
        from app.activity_load where activity_id = ${activity.id}`,
  );
  const stored = storedRes.rows[0];
  const expectedRevision = streams?.revision ?? null;
  const expectedVersion = thresholdsVersion(thresholds, settings);
  const storedIsCurrent =
    stored !== undefined &&
    Number(stored.activity_version) === activity.version &&
    stored.stream_revision === expectedRevision &&
    stored.thresholds_version === expectedVersion;

  const needsHrZones = streams !== undefined && streams.channels.includes('heartRate') && storage !== undefined;
  const needsStreamForLoad = !storedIsCurrent && streams !== undefined;
  const fullStream = needsHrZones || needsStreamForLoad ? await readFullStream(tx, storage, activity.id) : undefined;

  const heartRateZones = needsHrZones ? zonesFor(fullStream, thresholds, activity.maxHeartRate) : undefined;

  if (storedIsCurrent) {
    return {
      heartRateZones,
      trainingLoad: {
        model: settings.model,
        value: stored.load_value,
        method: stored.method,
        intensityFactor: stored.intensity_factor,
        isEstimate: stored.is_estimate,
        thresholds: stored.method === null ? [] : [...appliedLoadThresholds(stored.method, thresholds)],
      },
    };
  }

  if (streams !== undefined && fullStream === undefined) {
    if (stored !== undefined) {
      const parsed = parseStoredThresholdsVersion(stored.thresholds_version);
      return {
        heartRateZones,
        trainingLoad: {
          model: parsed.model ?? settings.model,
          value: stored.load_value,
          method: stored.method,
          intensityFactor: stored.intensity_factor,
          isEstimate: stored.is_estimate,
          thresholds:
            stored.method === null
              ? []
              : [...appliedLoadThresholds(stored.method, thresholds)].length > 0
                ? [...appliedLoadThresholds(stored.method, thresholds)]
                : parsed.thresholds,
        },
      };
    }
    return {
      heartRateZones,
      trainingLoad: {
        model: settings.model,
        value: null,
        method: null,
        intensityFactor: null,
        isEstimate: false,
        thresholds: [],
      },
    };
  }

  const computed = sessionLoad(toLoadSession(activity, fullStream), thresholds, settings);
  return {
    heartRateZones,
    trainingLoad: {
      model: settings.model,
      value: computed?.load ?? null,
      method: computed?.method ?? null,
      intensityFactor: computed?.intensityFactor ?? null,
      isEstimate: computed?.isEstimate ?? false,
      thresholds: computed ? [...appliedLoadThresholds(computed.method, thresholds)] : [],
    },
  };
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
