import { cumulativeDistance, fillGaps, type ActivityStream, type EnduranceSport } from './stream.js';

/** Standard best-effort distance categories per endurance sport. */
export type BestEffortCategory =
  | 'best_1k'
  | 'best_5k'
  | 'best_10k'
  | 'best_half_marathon'
  | 'best_marathon'
  | 'best_20k'
  | 'best_40k'
  | 'best_400m'
  | 'best_1000m';

/** Summary-level personal record categories available for every sport, with or without streams. */
export type SummaryRecordCategory = 'longest_distance' | 'longest_duration' | 'highest_elevation_gain';

export type PersonalRecordCategory = BestEffortCategory | SummaryRecordCategory;

export type PersonalRecordUnit = 'seconds' | 'metres';

export interface DistanceEffortSpec {
  readonly category: BestEffortCategory;
  readonly distanceM: number;
}

/** Standard distances for stream-based best efforts, in ascending order per sport. */
export const STANDARD_EFFORT_DISTANCES: Readonly<Record<EnduranceSport, readonly DistanceEffortSpec[]>> = {
  run: [
    { category: 'best_1k', distanceM: 1_000 },
    { category: 'best_5k', distanceM: 5_000 },
    { category: 'best_10k', distanceM: 10_000 },
    { category: 'best_half_marathon', distanceM: 21_097.5 },
    { category: 'best_marathon', distanceM: 42_195 },
  ],
  ride: [
    { category: 'best_20k', distanceM: 20_000 },
    { category: 'best_40k', distanceM: 40_000 },
  ],
  hike: [],
  swim_pool: [
    { category: 'best_400m', distanceM: 400 },
    { category: 'best_1000m', distanceM: 1_000 },
  ],
  swim_open_water: [
    { category: 'best_400m', distanceM: 400 },
    { category: 'best_1000m', distanceM: 1_000 },
  ],
  other: [],
};

/**
 * All unique standard best-effort distances across all endurance sports, in ascending order. Computing and persisting
 * these sport-agnostically on stream ingest ensures sport edits never stale stored personal-record efforts.
 */
export const ALL_STANDARD_EFFORT_DISTANCES_M: readonly number[] = [
  400, 1_000, 5_000, 10_000, 20_000, 21_097.5, 40_000, 42_195,
];

/** Canonical display order of all personal record categories within a sport. */
export const PERSONAL_RECORD_CATEGORY_ORDER: readonly PersonalRecordCategory[] = [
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
];

/** Sports with personal records; `other` mixes unrelated sports (padel, HIIT …), so it has none. */
const SPORT_ORDER: readonly EnduranceSport[] = ['run', 'ride', 'hike', 'swim_pool', 'swim_open_water'];

/**
 * A backward drop larger than this in a device distance column is treated as a counter reset rather than GPS/sensor
 * jitter — unless the very next observed sample jumps straight back to the prior high-water mark at an implausible
 * speed (identifying a transient zero/low-value glitch).
 */
export const DISTANCE_RESET_DROP_M = 50;
/** Upper bound on plausible single-step recovery speed (90 km/h) when classifying a one-sample drop. */
export const GLITCH_RECOVERY_SPEED_MPS = 25;
/** Fallback single-step recovery speed cap when no prior moving speed has been observed yet. */
const DEFAULT_GLITCH_RECOVERY_SPEED_MPS = 12;
/** Multiplier on the prior segment's moving speed above which a single-sample bounce back to the peak is a glitch. */
const GLITCH_SPEED_MULTIPLIER = 1.5;

/** Sport-agnostic best effort for a single distance (persisted in `app.activity_streams.best_efforts`). */
export interface DistanceBestEffort {
  readonly distanceM: number;
  /** Fastest elapsed time in seconds covering `distanceM`. */
  readonly elapsedS: number;
  readonly startS: number;
  readonly endS: number;
}

export interface BestEffort extends DistanceBestEffort {
  readonly category: BestEffortCategory;
}

export interface ActivityRecordInput {
  readonly id: string;
  readonly sport: EnduranceSport;
  readonly startedAt: string;
  readonly title: string | null;
  readonly durationS: number;
  readonly distanceM: number | null;
  readonly elevationGainM: number | null;
  /** Precomputed full-stream distance efforts (e.g. stored in `app.activity_streams.best_efforts`). */
  readonly bestEfforts?: readonly DistanceBestEffort[] | undefined;
  /** Full stream fallback when precomputed `bestEfforts` are absent (e.g. legacy rows). */
  readonly stream?: ActivityStream | undefined;
}

export interface ComputedPersonalRecord {
  readonly sport: EnduranceSport;
  readonly category: PersonalRecordCategory;
  readonly unit: PersonalRecordUnit;
  readonly value: number;
  readonly distanceM: number | null;
  readonly activityId: string;
  readonly activityTitle: string | null;
  readonly achievedAt: string;
}

/**
 * Resolves a monotonically non-decreasing cumulative distance series in O(n):
 * - When a device `distance` column has observed values, classifies backward dips strictly on the observed (non-null)
 *   samples BEFORE filling gaps so a missing sample after a zero glitch cannot be interpolated into a fake reset.
 * - Small backward dips (`<= DISTANCE_RESET_DROP_M`) hold the running total so jitter never adds phantom distance.
 * - Large drops (`> DISTANCE_RESET_DROP_M`) followed on the next observed sample by a jump straight back to the prior
 *   high-water mark faster than `min(GLITCH_RECOVERY_SPEED_MPS, 1.5 × priorMovingSpeed)` are discarded as transient
 *   sensor glitches and bridged via linear interpolation across the surrounding valid samples.
 * - Otherwise a large drop is unwrapped as a device counter reset (e.g. `[0, 900, 0, 900]` -> `[0, 900, 900, 1800]`),
 *   preserving accumulated distance and counting subsequent progress cleanly.
 * - When no device distance samples exist, falls back to GPS-derived `cumulativeDistance(stream)` (already monotonic).
 */
function resolvedDistance(stream: ActivityStream): number[] | null {
  const { time, distance } = stream;
  const n = time.length;
  if (n < 2) return null;

  if (distance !== undefined && distance.length === n) {
    const obs: { idx: number; t: number; d: number }[] = [];
    for (let idx = 0; idx < n; idx++) {
      const v = distance[idx];
      if (v !== null && v !== undefined && Number.isFinite(v) && v >= 0) {
        obs.push({ idx, t: time[idx]!, d: v });
      }
    }
    if (obs.length > 0) {
      if (obs.length < 2) return null;
      const unwrapped: (number | null)[] = Array.from({ length: n }, () => null);
      let acc = obs[0]!.d;
      let segmentHigh = obs[0]!.d;
      let segmentDist = 0;
      let segmentMovingDt = 0;
      let prevValidT = obs[0]!.t;
      unwrapped[obs[0]!.idx] = acc;

      let m = 1;
      while (m < obs.length) {
        const cur = obs[m]!;
        if (cur.d >= segmentHigh) {
          const delta = cur.d - segmentHigh;
          if (delta > 0) {
            const stepDt = cur.t - prevValidT;
            if (stepDt > 0) segmentMovingDt += stepDt;
            segmentDist += delta;
          }
          acc += delta;
          segmentHigh = cur.d;
          prevValidT = cur.t;
          unwrapped[cur.idx] = acc;
          m++;
        } else if (segmentHigh - cur.d <= DISTANCE_RESET_DROP_M) {
          prevValidT = cur.t;
          unwrapped[cur.idx] = acc;
          m++;
        } else {
          let k = m + 1;
          while (k < obs.length && obs[k]!.d === cur.d) k++;
          const next = k < obs.length ? obs[k] : undefined;
          if (next === undefined) {
            // Trailing drop at the end of the stream: leave null so fillGaps holds `acc`.
            m = k;
          } else if (next.d < segmentHigh - DISTANCE_RESET_DROP_M) {
            // Confirmed counter reset: the counter stays low and resumes climbing from `cur.d`.
            segmentHigh = cur.d;
            segmentDist = 0;
            segmentMovingDt = 0;
            prevValidT = obs[k - 1]!.t;
            for (let j = m; j < k; j++) unwrapped[obs[j]!.idx] = acc;
            m = k;
          } else {
            // Next observed sample jumps straight back to the prior high-water mark: check if recovery speed is plausible.
            const dt = next.t - obs[k - 1]!.t;
            const recoverySpeed = dt > 0 ? (next.d - cur.d) / dt : Infinity;
            const priorMovingSpeed = segmentMovingDt > 0 ? segmentDist / segmentMovingDt : undefined;
            const maxAllowedRecoverySpeed =
              priorMovingSpeed !== undefined && priorMovingSpeed > 0
                ? Math.min(GLITCH_RECOVERY_SPEED_MPS, priorMovingSpeed * GLITCH_SPEED_MULTIPLIER)
                : DEFAULT_GLITCH_RECOVERY_SPEED_MPS;
            if (recoverySpeed > maxAllowedRecoverySpeed) {
              // Single-sample (or flat-zero) glitch: leave null so fillGaps bridges cleanly across valid samples.
              m = k;
            } else {
              segmentHigh = cur.d;
              segmentDist = 0;
              segmentMovingDt = 0;
              prevValidT = obs[k - 1]!.t;
              for (let j = m; j < k; j++) unwrapped[obs[j]!.idx] = acc;
              m = k;
            }
          }
        }
      }
      return fillGaps(time, unwrapped);
    }
  }

  return cumulativeDistance(stream);
}

function bestEffortOnDistance(
  time: readonly number[],
  dist: readonly number[],
  targetDistanceM: number,
): { readonly elapsedS: number; readonly startS: number; readonly endS: number } | null {
  const n = dist.length;
  if (n < 2 || !Number.isFinite(targetDistanceM) || targetDistanceM <= 0) return null;
  if (dist[n - 1]! - dist[0]! < targetDistanceM) return null;

  let best: { elapsedS: number; startS: number; endS: number } | null = null;
  const consider = (startS: number, endS: number) => {
    const elapsedS = endS - startS;
    if (!Number.isFinite(elapsedS) || elapsedS <= 0) return;
    if (best === null || elapsedS < best.elapsedS) best = { elapsedS, startS, endS };
  };

  // Forward pass: window starts at sample `i`, ends at interpolated time `tEnd`.
  let j = 1;
  for (let i = 0; i < n - 1; i++) {
    const target = dist[i]! + targetDistanceM;
    while (j < n && dist[j]! < target) j++;
    if (j >= n) break;
    const prev = j - 1;
    const d0 = dist[prev]!;
    const d1 = dist[j]!;
    const f = d1 > d0 ? (target - d0) / (d1 - d0) : 0;
    const tEnd = time[prev]! + f * (time[j]! - time[prev]!);
    consider(time[i]!, tEnd);
  }

  // Backward-anchored pass: window ends at sample `endIdx`, starts at interpolated time `tStart`.
  let i = 0;
  for (let endIdx = 1; endIdx < n; endIdx++) {
    const neededStart = dist[endIdx]! - targetDistanceM;
    if (neededStart < dist[0]!) continue;
    while (i + 1 < endIdx && dist[i + 1]! <= neededStart) i++;
    const d0 = dist[i]!;
    const d1 = dist[i + 1]!;
    const f = d1 > d0 ? (neededStart - d0) / (d1 - d0) : 0;
    const tStart = time[i]! + f * (time[i + 1]! - time[i]!);
    consider(tStart, time[endIdx]!);
  }

  return best;
}

/**
 * Fastest elapsed time to cover `targetDistanceM` anywhere inside a stream, using an O(n) two-pointer sliding window
 * with linear interpolation on both endpoints (checking windows anchored at every sample start and every sample end,
 * which covers the exact global optimum for any piecewise-linear distance curve).
 *
 * Elapsed time is used intentionally: pauses inside an effort count against a distance personal record.
 * Returns `null` when the stream has no distance data or does not cover `targetDistanceM`.
 */
export function bestEffortForDistance(
  stream: ActivityStream,
  targetDistanceM: number,
): { readonly elapsedS: number; readonly startS: number; readonly endS: number } | null {
  const { time } = stream;
  if (time.length < 2 || !Number.isFinite(targetDistanceM) || targetDistanceM <= 0) return null;
  const dist = resolvedDistance(stream);
  if (dist === null || dist.length !== time.length) return null;
  return bestEffortOnDistance(time, dist, targetDistanceM);
}

/**
 * Computes best efforts for a list of distances in one distance-unwrapping pass over the full stream. Defaults to
 * `ALL_STANDARD_EFFORT_DISTANCES_M` so results can be persisted sport-agnostically on stream ingest.
 */
export function bestEffortsForDistances(
  stream: ActivityStream,
  distancesM: readonly number[] = ALL_STANDARD_EFFORT_DISTANCES_M,
): DistanceBestEffort[] {
  const { time } = stream;
  if (time.length < 2) return [];
  const dist = resolvedDistance(stream);
  if (dist === null || dist.length !== time.length) return [];
  const results: DistanceBestEffort[] = [];
  for (const distanceM of distancesM) {
    const effort = bestEffortOnDistance(time, dist, distanceM);
    if (effort !== null) results.push({ distanceM, ...effort });
  }
  return results;
}

/** Computes all standard distance best efforts achievable from a single activity stream for a given sport. */
export function bestEffortsFromStream(stream: ActivityStream, sport: EnduranceSport): BestEffort[] {
  const specs = STANDARD_EFFORT_DISTANCES[sport];
  if (specs.length === 0) return [];
  const byDistance = new Map(
    bestEffortsForDistances(
      stream,
      specs.map((s) => s.distanceM),
    ).map((effort) => [effort.distanceM, effort]),
  );
  const results: BestEffort[] = [];
  for (const spec of specs) {
    const effort = byDistance.get(spec.distanceM);
    if (effort !== null && effort !== undefined) {
      results.push({ category: spec.category, ...effort });
    }
  }
  return results;
}

/**
 * Aggregates personal records across a set of activities:
 * - Standard distance best efforts from precomputed `bestEfforts` (matching the activity's current `sport`) or a
 *   full-stream fallback (fastest elapsed time wins).
 * - Summary-level records per sport (`longest_distance`, `longest_duration`, `highest_elevation_gain`) from every
 *   activity, with or without streams (highest positive value wins).
 *
 * Ties break deterministically by earliest `startedAt`, then lexicographically smallest `id`.
 */
export function computePersonalRecords(activities: readonly ActivityRecordInput[]): ComputedPersonalRecord[] {
  const best = new Map<string, ComputedPersonalRecord>();

  const consider = (candidate: ComputedPersonalRecord, lowerIsBetter: boolean) => {
    const key = `${candidate.sport}:${candidate.category}`;
    const existing = best.get(key);
    if (existing === undefined) {
      best.set(key, candidate);
      return;
    }
    const better = lowerIsBetter ? candidate.value < existing.value : candidate.value > existing.value;
    const tied = candidate.value === existing.value;
    const earlierTie =
      tied &&
      (candidate.achievedAt < existing.achievedAt ||
        (candidate.achievedAt === existing.achievedAt && candidate.activityId < existing.activityId));
    if (better || earlierTie) best.set(key, candidate);
  };

  for (const activity of activities) {
    const base = {
      sport: activity.sport,
      activityId: activity.id,
      activityTitle: activity.title,
      achievedAt: activity.startedAt,
    };

    if (activity.distanceM !== null && Number.isFinite(activity.distanceM) && activity.distanceM > 0) {
      consider(
        { ...base, category: 'longest_distance', unit: 'metres', value: activity.distanceM, distanceM: null },
        false,
      );
    }

    if (Number.isFinite(activity.durationS) && activity.durationS > 0) {
      consider(
        { ...base, category: 'longest_duration', unit: 'seconds', value: activity.durationS, distanceM: null },
        false,
      );
    }

    if (activity.elevationGainM !== null && Number.isFinite(activity.elevationGainM) && activity.elevationGainM > 0) {
      consider(
        {
          ...base,
          category: 'highest_elevation_gain',
          unit: 'metres',
          value: activity.elevationGainM,
          distanceM: null,
        },
        false,
      );
    }

    if (activity.bestEfforts !== undefined) {
      const specs = STANDARD_EFFORT_DISTANCES[activity.sport];
      for (const spec of specs) {
        const match = activity.bestEfforts.find((e) => Math.abs(e.distanceM - spec.distanceM) < 1e-6);
        if (match !== undefined && Number.isFinite(match.elapsedS) && match.elapsedS > 0) {
          consider(
            {
              ...base,
              category: spec.category,
              unit: 'seconds',
              value: match.elapsedS,
              distanceM: spec.distanceM,
            },
            true,
          );
        }
      }
    } else if (activity.stream !== undefined) {
      for (const effort of bestEffortsFromStream(activity.stream, activity.sport)) {
        consider(
          {
            ...base,
            category: effort.category,
            unit: 'seconds',
            value: effort.elapsedS,
            distanceM: effort.distanceM,
          },
          true,
        );
      }
    }
  }

  const ordered: ComputedPersonalRecord[] = [];
  for (const sport of SPORT_ORDER) {
    for (const category of PERSONAL_RECORD_CATEGORY_ORDER) {
      const record = best.get(`${sport}:${category}`);
      if (record !== undefined) ordered.push(record);
    }
  }
  return ordered;
}
