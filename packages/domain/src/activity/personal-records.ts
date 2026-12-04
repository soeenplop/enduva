import { cumulativeDistance, type ActivityStream, type EnduranceSport } from './stream.js';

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
};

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

const SPORT_ORDER: readonly EnduranceSport[] = ['run', 'ride', 'hike', 'swim_pool', 'swim_open_water'];

export interface BestEffort {
  readonly category: BestEffortCategory;
  readonly distanceM: number;
  /** Fastest elapsed time in seconds covering `distanceM`. */
  readonly elapsedS: number;
  readonly startS: number;
  readonly endS: number;
}

export interface ActivityRecordInput {
  readonly id: string;
  readonly sport: EnduranceSport;
  readonly startedAt: string;
  readonly title: string | null;
  readonly durationS: number;
  readonly distanceM: number | null;
  readonly elevationGainM: number | null;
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

/** Enforces non-decreasing cumulative distance so noisy device samples cannot invert window lengths. */
function monotonicDistance(values: readonly number[]): number[] {
  const out: number[] = [];
  let max = values[0]!;
  for (const v of values) {
    if (v > max) max = v;
    out.push(max);
  }
  return out;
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
  const rawDistance = cumulativeDistance(stream);
  if (rawDistance === null || rawDistance.length !== time.length) return null;
  const dist = monotonicDistance(rawDistance);
  const n = dist.length;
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

  // Backward-anchored pass: window ends at sample `j`, starts at interpolated time `tStart`.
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

/** Computes all standard distance best efforts achievable from a single activity stream. */
export function bestEffortsFromStream(stream: ActivityStream, sport: EnduranceSport): BestEffort[] {
  const specs = STANDARD_EFFORT_DISTANCES[sport];
  const results: BestEffort[] = [];
  for (const spec of specs) {
    const effort = bestEffortForDistance(stream, spec.distanceM);
    if (effort !== null) {
      results.push({
        category: spec.category,
        distanceM: spec.distanceM,
        elapsedS: effort.elapsedS,
        startS: effort.startS,
        endS: effort.endS,
      });
    }
  }
  return results;
}

/**
 * Aggregates personal records across a set of activities:
 * - Standard distance best efforts from each activity's stream (fastest elapsed time wins).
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

    if (activity.stream !== undefined) {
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
