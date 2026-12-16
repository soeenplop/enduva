import { observedHrMax, PLAUSIBLE_HR_BPM } from '../load/thresholds.js';
import { heldValues, RECORDING_GAP_S, type ActivityStream } from './stream.js';

/**
 * Zone boundaries as fractions, giving five zones: below 60 %, 60-70 %, 70-80 %, 80-90 % and from 90 %. This is
 * the common five-zone model; users can replace it with their own boundaries.
 */
export const DEFAULT_ZONE_FRACTIONS: readonly number[] = [0.6, 0.7, 0.8, 0.9];

/** Number of bpm boundaries that split the five heart-rate zones (Z1–Z5). */
export const HR_ZONE_BOUNDARY_COUNT = DEFAULT_ZONE_FRACTIONS.length;

/**
 * Heart-rate zones are given as ascending boundaries in bpm: `n` boundaries define `n + 1` zones, where zone `i`
 * covers `[boundaries[i - 1], boundaries[i])`. The first zone is open downwards, the last upwards.
 */
export type HeartRateZoneBoundaries = readonly number[];

/** How the zone boundaries were derived (`custom` when set explicitly by the user). */
export type HeartRateZoneBasis = 'custom' | 'hr_reserve' | 'max_hr' | 'observed_max_hr';

/** Time spent in a single heart-rate zone. */
export interface HeartRateZoneBucket {
  /** One-based zone number (1..5 for the default five-zone model). */
  readonly zone: number;
  /** Inclusive lower boundary in bpm, or `null` for zone 1. */
  readonly minBpm: number | null;
  /** Exclusive upper boundary in bpm, or `null` for the top zone. */
  readonly maxBpm: number | null;
  /** Seconds spent in this zone (recording gaps excluded). */
  readonly seconds: number;
  /** Fraction of total zoned time in `[0, 1]`. */
  readonly share: number;
}

/** Complete heart-rate zone distribution for an activity stream, with full transparency on the boundary basis. */
export interface HeartRateZoneDistribution {
  readonly basis: HeartRateZoneBasis;
  /** True when any threshold used to build the boundaries was estimated rather than set by the user. */
  readonly isEstimate: boolean;
  readonly hrMax: number;
  readonly hrRest: number | null;
  readonly totalSeconds: number;
  readonly zones: readonly HeartRateZoneBucket[];
}

export interface HeartRateZoneOptions {
  /** Active max heart rate threshold on the activity's date (user-set or estimated). */
  readonly hrMax?: number | undefined;
  /** Active resting heart rate threshold on the activity's date (for Karvonen HRR). */
  readonly hrRest?: number | undefined;
  readonly isHrMaxEstimated?: boolean | undefined;
  readonly isHrRestEstimated?: boolean | undefined;
  /** Fallback max HR from the activity summary when the stream is too short for a 5-second rolling mean. */
  readonly maxHeartRateFallback?: number | null | undefined;
  /** User-set ascending bpm boundaries splitting Z1–Z5; overrides percentage-based derivation when valid. */
  readonly boundaries?: readonly number[] | undefined;
  readonly fractions?: readonly number[] | undefined;
  readonly maxGapS?: number | undefined;
}

/** Boundaries as fractions of maximum heart rate. */
export function zonesFromMaxHeartRate(
  hrMax: number,
  fractions: readonly number[] = DEFAULT_ZONE_FRACTIONS,
): HeartRateZoneBoundaries {
  return fractions.map((f) => f * hrMax);
}

/** Boundaries as fractions of heart-rate reserve (Karvonen): `rest + f × (max − rest)`. */
export function zonesFromHeartRateReserve(
  hrMax: number,
  hrRest: number,
  fractions: readonly number[] = DEFAULT_ZONE_FRACTIONS,
): HeartRateZoneBoundaries {
  return fractions.map((f) => hrRest + f * (hrMax - hrRest));
}

/** Zero-based zone of a heart rate. */
export function heartRateZone(boundaries: HeartRateZoneBoundaries, bpm: number): number {
  let zone = 0;
  while (zone < boundaries.length && bpm >= boundaries[zone]!) zone++;
  return zone;
}

/**
 * Valid physiological range for an individual heart-rate sample in bpm. Distinct from `PLAUSIBLE_HR_BPM` (which has a
 * 100 bpm floor for estimating HRmax): easy/recovery efforts legitimately drop to 40–95 bpm, while 0, negatives,
 * `< 30` and `> 250` bpm are sensor dropouts or spikes and must not contribute to zone time.
 */
export const VALID_HR_SAMPLE_BPM = { min: 30, max: 250 } as const;

const isValidHrSample = (bpm: number | null | undefined): bpm is number =>
  bpm != null && Number.isFinite(bpm) && bpm >= VALID_HR_SAMPLE_BPM.min && bpm <= VALID_HR_SAMPLE_BPM.max;

/** Whether `boundaries` is a valid four-boundary ascending bpm split for Z1–Z5. */
export function isValidHeartRateZoneBoundaries(
  boundaries: readonly number[] | null | undefined,
): boundaries is readonly number[] {
  if (!boundaries || boundaries.length !== HR_ZONE_BOUNDARY_COUNT) return false;
  for (let i = 0; i < boundaries.length; i++) {
    const value = boundaries[i]!;
    if (!isValidHrSample(value)) return false;
    if (i > 0 && value <= boundaries[i - 1]!) return false;
  }
  return true;
}

/**
 * Seconds spent in each zone (`boundaries.length + 1` entries). Each valid heart-rate sample is held until the next
 * one; invalid samples outside `VALID_HR_SAMPLE_BPM` are treated as missing (`null`), and spans longer than `maxGapS`
 * (auto-pause, sensor dropout) count towards no zone.
 */
export function timeInZones(
  stream: ActivityStream,
  boundaries: HeartRateZoneBoundaries,
  maxGapS = RECORDING_GAP_S,
): number[] {
  const seconds = Array.from({ length: boundaries.length + 1 }, () => 0);
  if (!stream.heartRate) return seconds;
  const filtered = stream.heartRate.map((bpm) => (isValidHrSample(bpm) ? bpm : null));
  for (const span of heldValues(stream.time, filtered, maxGapS)) {
    seconds[heartRateZone(boundaries, span.value)]! += span.endS - span.startS;
  }
  return seconds;
}

const isPlausibleHr = (bpm: number | null | undefined): bpm is number =>
  bpm != null && Number.isFinite(bpm) && bpm >= PLAUSIBLE_HR_BPM.min && bpm <= PLAUSIBLE_HR_BPM.max;

function fallbackObservedHrMax(stream: ActivityStream, maxHeartRateFallback?: number | null): number | null {
  const sustained = observedHrMax([stream]);
  if (sustained !== null) return sustained;
  let peak: number | null = null;
  for (const bpm of stream.heartRate ?? []) {
    if (isPlausibleHr(bpm) && (peak === null || bpm > peak)) peak = bpm;
  }
  if (peak !== null) return peak;
  return isPlausibleHr(maxHeartRateFallback) ? maxHeartRateFallback : null;
}

/**
 * Computes an activity's heart-rate zone distribution from its stream and active HR thresholds:
 * 1. User-set bpm boundaries (`custom`, `isEstimate: false`) when `boundaries` is a valid four-boundary split.
 * 2. Karvonen heart-rate reserve (`hr_reserve`) when both `hrMax` and `hrRest` (`0 < hrRest < hrMax`) are available.
 * 3. Percentage of maximum heart rate (`max_hr`) when `hrMax` is available without `hrRest`.
 * 4. Observed peak heart rate from the stream (`observed_max_hr`, marked `isEstimate: true`) when no HRmax threshold
 *    is configured, returning `null` if no plausible heart-rate data exists or no zoned duration is recorded.
 */
export function heartRateZoneDistribution(
  stream: ActivityStream,
  options: HeartRateZoneOptions = {},
): HeartRateZoneDistribution | null {
  if (!stream.heartRate || stream.time.length < 2) return null;
  const fractions = options.fractions ?? DEFAULT_ZONE_FRACTIONS;
  const maxGapS = options.maxGapS ?? RECORDING_GAP_S;

  let basis: HeartRateZoneBasis;
  let isEstimate: boolean;
  let hrMax: number;
  let hrRest: number | null = null;
  let boundaries: HeartRateZoneBoundaries;

  if (isValidHeartRateZoneBoundaries(options.boundaries)) {
    basis = 'custom';
    isEstimate = false;
    boundaries = options.boundaries;
    const configuredMax =
      options.hrMax !== undefined && Number.isFinite(options.hrMax) && options.hrMax > 0 ? options.hrMax : null;
    hrMax =
      configuredMax ??
      fallbackObservedHrMax(stream, options.maxHeartRateFallback) ??
      boundaries[boundaries.length - 1]!;
    if (
      options.hrRest !== undefined &&
      Number.isFinite(options.hrRest) &&
      options.hrRest > 0 &&
      options.hrRest < hrMax
    ) {
      hrRest = options.hrRest;
    }
  } else if (options.hrMax !== undefined && Number.isFinite(options.hrMax) && options.hrMax > 0) {
    hrMax = options.hrMax;
    if (
      options.hrRest !== undefined &&
      Number.isFinite(options.hrRest) &&
      options.hrRest > 0 &&
      options.hrRest < hrMax
    ) {
      basis = 'hr_reserve';
      hrRest = options.hrRest;
      isEstimate = Boolean(options.isHrMaxEstimated || options.isHrRestEstimated);
      boundaries = zonesFromHeartRateReserve(hrMax, hrRest, fractions);
    } else {
      basis = 'max_hr';
      isEstimate = Boolean(options.isHrMaxEstimated);
      boundaries = zonesFromMaxHeartRate(hrMax, fractions);
    }
  } else {
    const observed = fallbackObservedHrMax(stream, options.maxHeartRateFallback);
    if (observed === null) return null;
    basis = 'observed_max_hr';
    isEstimate = true;
    hrMax = observed;
    boundaries = zonesFromMaxHeartRate(hrMax, fractions);
  }

  const seconds = timeInZones(stream, boundaries, maxGapS);
  const totalSeconds = seconds.reduce((sum, value) => sum + value, 0);
  if (totalSeconds <= 0) return null;

  const zones: HeartRateZoneBucket[] = seconds.map((sec, i) => ({
    zone: i + 1,
    minBpm: i === 0 ? null : boundaries[i - 1]!,
    maxBpm: i === boundaries.length ? null : boundaries[i]!,
    seconds: sec,
    share: sec / totalSeconds,
  }));

  return { basis, isEstimate, hrMax, hrRest, totalSeconds, zones };
}
