// The session block of an AI context (#518): one endurance activity's numbers, its laps by kind, swim sets, heart-rate
// zones, drift and best efforts. Data-minimised (docs/privacy/ai-data-flows.md): numbers only, no title, notes, start
// time, device or route. Laps, kilometre splits and swim sets are separate, labelled lists: they are different views of
// the same session and must never be added up (the model did, #518).
import { buffer } from 'node:stream/consumers';

import type { Transaction } from '@enduva/db';
import {
  type ActivityStream,
  heartRateZoneDistribution,
  heldValues,
  type HeldValue,
  STANDARD_EFFORT_DISTANCES,
} from '@enduva/domain';
import { sql } from 'drizzle-orm';

import { openCurrentStream, parseStream } from '../../activities/streams.js';
import type { Storage } from '../../storage/storage.js';
import { thresholdsOn } from '../../training-load/thresholds.js';
import { formatPace, type PaceOrSpeed, paceOrSpeed } from './pace.js';
import { round } from './round.js';

/**
 * The sport variants sent to the model: the ones the iOS app and the file import set (HealthKit, FIT sub-sports). Any
 * other `subType` is a client-chosen slug that may be a personal label, so it is never sent.
 */
export const SESSION_SUB_TYPES: ReadonlySet<string> = new Set([
  'indoor',
  'outdoor',
  'trail',
  'road',
  'track',
  'treadmill',
  'walking',
  'mountain',
  'gravel_cycling',
  'indoor_cycling',
  'virtual_activity',
  'cyclocross',
  'lap_swimming',
  'open_water',
]);

/** Most entries per list (device laps, kilometre splits, swim sets): enough to read pacing, bounded for long sessions. */
export const SESSION_MAX_ENTRIES = 30;
/** A pause between two pool lengths at least this long ends a swim set. */
export const SWIM_SET_REST_S = 10;
/** Drift needs at least this much recorded time. */
export const DRIFT_MIN_S = 600;
/** Speed samples below this count as standing still and are left out of the drift's speed. */
const MOVING_MPS = 0.3;

type N = number | null;

export interface StoredLap {
  readonly kind: string;
  readonly startOffsetS: number;
  readonly durationS: number;
  readonly distanceM: N;
  readonly avgHeartRate: N;
  readonly avgSpeedMps: N;
}

/** A stream-derived 1 km split (`activity_streams.splits`), as stored. */
export interface StoredSplit {
  readonly movingS: number;
  readonly distanceM: number;
  readonly avgHeartRate: N;
}

/** An activity as stored, with its load: what the session block is built from. */
export type StoredSession = {
  readonly sport: string;
  readonly sub_type: string | null;
  readonly duration_s: number;
  readonly moving_time_s: N;
  readonly distance_m: N;
  readonly elevation_gain_m: N;
  readonly avg_heart_rate: N;
  readonly max_heart_rate: N;
  readonly avg_speed_mps: N;
  readonly avg_cadence: N;
  readonly energy_kcal: N;
  readonly rpe: N;
  readonly load_value: N;
  readonly load_method: string | null;
  readonly laps: readonly StoredLap[];
  /** Stream-derived 1 km splits, used when the activity has no `auto_km` laps. */
  readonly splits: readonly StoredSplit[] | null;
  /** Stream-derived best efforts (`{ distanceM, elapsedS }`), if any. */
  readonly best_efforts: readonly { distanceM: number; elapsedS: number }[] | null;
};

/** A lap or split; its pace (`m:ss min/km`, swims `min/100 m`) or, for rides, speed in km/h. */
export type SessionLap = {
  readonly durationS: number;
  readonly distanceM: N;
  readonly avgHeartRate: N;
} & PaceOrSpeed;

export interface SwimSet {
  readonly lengths: number;
  /** Null if a length has no distance. */
  readonly distanceM: N;
  readonly durationS: number;
  /** Pace (`m:ss min/100 m`) over the lengths with a distance. */
  readonly pace: string | null;
  readonly avgHeartRate: N;
  /** The pause before the next set; null after the last. */
  readonly restAfterS: N;
}

export interface SessionZones {
  /** How the zone boundaries were derived (`custom`, `hr_reserve`, `max_hr`, `observed_max_hr`). */
  readonly basis: string;
  readonly isEstimate: boolean;
  /** Lower bound of zones 2..5, in bpm. */
  readonly boundsBpm: readonly number[];
  /** Share of time per zone 1..5, in percent. */
  readonly percent: readonly number[];
}

export interface SessionHalf {
  readonly avgHeartRate: N;
  readonly avgSpeedMps: N;
}

export interface SessionDrift {
  readonly firstHalf: SessionHalf;
  readonly secondHalf: SessionHalf;
  /** Loss of speed per heartbeat from the first to the second half, in percent (positive: the heart rate drifted up). */
  readonly decouplingPercent: N;
}

/** `SessionDrift` as the model gets it: each half's pace or speed instead of m/s. */
export interface ModelDrift {
  readonly firstHalf: { readonly avgHeartRate: N } & PaceOrSpeed;
  readonly secondHalf: { readonly avgHeartRate: N } & PaceOrSpeed;
  readonly decouplingPercent: N;
}

/** Derived from the full stream (Storage), if there is one. */
export interface StreamFacts {
  readonly heartRateZones?: SessionZones | undefined;
  readonly drift?: SessionDrift | undefined;
}

/** The session as the model gets it: average pace (`m:ss min/km`, swims `min/100 m`) or, for rides, speed in km/h. */
export type SessionContext = {
  readonly sport: string;
  readonly subType: string | null;
  readonly durationS: number;
  readonly movingTimeS: N;
  readonly distanceM: N;
  readonly elevationGainM: N;
  readonly avgHeartRate: N;
  readonly maxHeartRate: N;
} & PaceOrSpeed & {
    readonly avgCadence: N;
    readonly energyKcal: N;
    readonly rpe: N;
    /** Load on the user's load model and its method (ADR-0006), if computed. */
    readonly load: { readonly value: number; readonly method: string } | null;
    /** Laps the device or the user recorded. */
    readonly deviceLaps?: readonly SessionLap[];
    /** Automatic 1 km splits. */
    readonly kmSplits?: readonly SessionLap[];
    /** Pool lengths grouped into sets. */
    readonly swimSets?: readonly SwimSet[];
    readonly heartRateZones?: SessionZones;
    readonly drift?: ModelDrift;
    /** This session's best times over the sport's standard distances, in seconds by metres. */
    readonly bestEfforts?: readonly { readonly distanceM: number; readonly seconds: number }[];
  };

const lap =
  (sport: string) =>
  (l: { durationS: number; distanceM: N; avgHeartRate: N; avgSpeedMps: N }): SessionLap => ({
    durationS: round(l.durationS, 0)!,
    distanceM: round(l.distanceM, 0),
    avgHeartRate: round(l.avgHeartRate, 0),
    ...paceOrSpeed(sport, l.avgSpeedMps),
  });

const modelDrift = (sport: string, d: SessionDrift): ModelDrift => {
  const half = (h: SessionHalf) => ({ avgHeartRate: h.avgHeartRate, ...paceOrSpeed(sport, h.avgSpeedMps) });
  return { firstHalf: half(d.firstHalf), secondHalf: half(d.secondHalf), decouplingPercent: d.decouplingPercent };
};

/** Consecutive pool lengths, split at pauses of at least `SWIM_SET_REST_S`, as sets with their pace. */
export function swimSets(laps: readonly StoredLap[]): SwimSet[] {
  const lengths = laps.filter((l) => l.kind === 'pool_length').toSorted((a, b) => a.startOffsetS - b.startOffsetS);
  const groups: StoredLap[][] = [];
  for (const length of lengths) {
    const group = groups.at(-1);
    const last = group?.at(-1);
    if (
      group === undefined ||
      last === undefined ||
      length.startOffsetS - (last.startOffsetS + last.durationS) >= SWIM_SET_REST_S
    )
      groups.push([length]);
    else group.push(length);
  }
  return groups.map((group, i) => {
    const last = group.at(-1)!;
    const durationS = group.reduce((sum, l) => sum + l.durationS, 0);
    // Pace from the lengths with a distance only, so a length without one doesn't slow it down.
    const measured = group.filter((l) => l.distanceM !== null && l.distanceM > 0);
    const measuredM = measured.reduce((sum, l) => sum + l.distanceM!, 0);
    const measuredS = measured.reduce((sum, l) => sum + l.durationS, 0);
    const hr = group.filter((l) => l.avgHeartRate !== null);
    const next = groups[i + 1]?.[0];
    return {
      lengths: group.length,
      distanceM: measured.length === group.length ? round(measuredM, 0) : null,
      durationS: round(durationS, 0)!,
      pace: measuredS > 0 ? formatPace(measuredM / measuredS, true) : null,
      avgHeartRate:
        hr.length === 0
          ? null
          : round(
              hr.reduce((sum, l) => sum + l.avgHeartRate! * l.durationS, 0) /
                hr.reduce((sum, l) => sum + l.durationS, 0),
              0,
            ),
      restAfterS: next === undefined ? null : round(next.startOffsetS - (last.startOffsetS + last.durationS), 0),
    };
  });
}

/** Time-weighted mean of held values in `[from, to)`. */
function meanBetween(values: readonly HeldValue[], from: number, to: number): N {
  let weighted = 0;
  let total = 0;
  for (const v of values) {
    const span = Math.min(v.endS, to) - Math.max(v.startS, from);
    if (span <= 0) continue;
    weighted += v.value * span;
    total += span;
  }
  return total > 0 ? weighted / total : null;
}

/** First vs second half (by recorded time) of the heart rate and the moving speed. */
export function drift(stream: ActivityStream): SessionDrift | undefined {
  const time = stream.time;
  if (time.length < 2) return undefined;
  const start = time[0]!;
  const end = time.at(-1)!;
  if (end - start < DRIFT_MIN_S) return undefined;
  const mid = (start + end) / 2;
  const hr = stream.heartRate === undefined ? [] : heldValues(time, stream.heartRate);
  const speed = stream.speed === undefined ? [] : heldValues(time, stream.speed).filter((v) => v.value >= MOVING_MPS);
  const half = (from: number, to: number): SessionHalf => ({
    avgHeartRate: round(meanBetween(hr, from, to), 0),
    avgSpeedMps: round(meanBetween(speed, from, to), 2),
  });
  const firstHalf = half(start, mid);
  const secondHalf = half(mid, end + 1);
  if (firstHalf.avgHeartRate === null && firstHalf.avgSpeedMps === null) return undefined;
  const efficiency = (h: SessionHalf) =>
    h.avgHeartRate === null || h.avgSpeedMps === null || h.avgHeartRate === 0 ? null : h.avgSpeedMps / h.avgHeartRate;
  const e1 = efficiency(firstHalf);
  const e2 = efficiency(secondHalf);
  return {
    firstHalf,
    secondHalf,
    decouplingPercent: e1 === null || e2 === null || e1 === 0 ? null : round(((e1 - e2) / e1) * 100, 1),
  };
}

/** The session block from a stored activity and what its stream gave. Fixed key order: the same input renders the same. */
export function sessionContext(row: StoredSession, stream: StreamFacts = {}): SessionContext {
  const deviceLaps = row.laps.filter((l) => l.kind === 'device_lap');
  const autoKm = row.laps.filter((l) => l.kind === 'auto_km');
  const isSwim = row.sport === 'swim_pool' || row.sport === 'swim_open_water';
  const toLap = lap(row.sport);
  const kmSplits: SessionLap[] =
    autoKm.length > 0
      ? autoKm.map(toLap)
      : isSwim
        ? []
        : (row.splits ?? []).map((s) =>
            toLap({
              durationS: s.movingS,
              distanceM: s.distanceM,
              avgHeartRate: s.avgHeartRate,
              avgSpeedMps: s.movingS > 0 ? s.distanceM / s.movingS : null,
            }),
          );
  const sets = swimSets(row.laps);
  const standard = new Set(
    (STANDARD_EFFORT_DISTANCES[row.sport as keyof typeof STANDARD_EFFORT_DISTANCES] ?? []).map((d) => d.distanceM),
  );
  const bestEfforts = (row.best_efforts ?? [])
    .filter((e) => standard.has(e.distanceM))
    .map((e) => ({ distanceM: e.distanceM, seconds: round(e.elapsedS, 0)! }));
  return {
    sport: row.sport,
    subType: row.sub_type !== null && SESSION_SUB_TYPES.has(row.sub_type) ? row.sub_type : null,
    durationS: round(row.duration_s, 0)!,
    movingTimeS: round(row.moving_time_s, 0),
    distanceM: round(row.distance_m, 0),
    elevationGainM: round(row.elevation_gain_m, 0),
    avgHeartRate: round(row.avg_heart_rate, 0),
    maxHeartRate: round(row.max_heart_rate, 0),
    ...paceOrSpeed(row.sport, row.avg_speed_mps),
    avgCadence: round(row.avg_cadence, 0),
    energyKcal: round(row.energy_kcal, 0),
    rpe: row.rpe,
    load:
      row.load_value === null || row.load_method === null
        ? null
        : { value: round(row.load_value, 1)!, method: row.load_method },
    ...(deviceLaps.length > 0 ? { deviceLaps: deviceLaps.slice(0, SESSION_MAX_ENTRIES).map(toLap) } : {}),
    ...(kmSplits.length > 0 ? { kmSplits: kmSplits.slice(0, SESSION_MAX_ENTRIES) } : {}),
    ...(sets.length > 0 ? { swimSets: sets.slice(0, SESSION_MAX_ENTRIES) } : {}),
    ...(stream.heartRateZones === undefined ? {} : { heartRateZones: stream.heartRateZones }),
    ...(stream.drift === undefined ? {} : { drift: modelDrift(row.sport, stream.drift) }),
    ...(bestEfforts.length > 0 ? { bestEfforts } : {}),
  };
}

/** The columns `sessionContext` needs, for a query over `app.activities a`. */
export const SESSION_COLUMNS = sql`a.sport, a.sub_type, a.duration_s, a.moving_time_s, a.distance_m, a.elevation_gain_m,
  a.avg_heart_rate, a.max_heart_rate, a.avg_speed_mps, a.avg_cadence, a.energy_kcal, a.rpe,
  l.load_value::float8 as load_value, l.method as load_method, a.laps, s.splits, s.best_efforts`;
/** The joins `SESSION_COLUMNS` reads from. */
export const SESSION_JOINS = sql`left join app.activity_load l on l.activity_id = a.id
  left join app.activity_streams s on s.activity_id = a.id`;

/**
 * Heart-rate zones (with the user's thresholds on the activity's local day) and drift from the activity's full stream.
 * Nothing if there's no Storage, no stream, or it can't be read now: the analysis goes without them.
 */
export async function streamFacts(
  tx: Transaction,
  storage: Storage | undefined,
  activity: { readonly id: string; readonly localDate: string; readonly maxHeartRate: N },
): Promise<StreamFacts> {
  if (storage === undefined) return {};
  let stream: ActivityStream | undefined;
  try {
    const body = await openCurrentStream(tx, storage, activity.id);
    if (body !== undefined) stream = parseStream(await buffer(body)) as ActivityStream;
  } catch {
    return {};
  }
  if (stream === undefined) return {};
  const thresholds = await thresholdsOn(tx, activity.localDate);
  const zones = heartRateZoneDistribution(stream, {
    boundaries: thresholds.hrZoneBoundaries,
    hrMax: thresholds.hrMax,
    hrRest: thresholds.hrRest,
    isHrMaxEstimated: thresholds.estimated?.includes('hrMax'),
    isHrRestEstimated: thresholds.estimated?.includes('hrRest'),
    maxHeartRateFallback: activity.maxHeartRate,
  });
  return {
    heartRateZones:
      zones === null
        ? undefined
        : {
            basis: zones.basis,
            isEstimate: zones.isEstimate,
            boundsBpm: zones.zones.slice(1).map((z) => round(z.minBpm, 0)!),
            percent: zones.zones.map((z) => round(z.share * 100, 0)!),
          },
    drift: drift(stream),
  };
}
