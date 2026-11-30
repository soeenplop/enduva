import { heldValues, RECORDING_GAP_S, type ActivityStream } from './stream.js';

/**
 * Zone boundaries as fractions, giving five zones: below 60 %, 60-70 %, 70-80 %, 80-90 % and from 90 %. This is
 * the common five-zone model; users can replace it with their own boundaries.
 */
export const DEFAULT_ZONE_FRACTIONS: readonly number[] = [0.6, 0.7, 0.8, 0.9];

/**
 * Heart-rate zones are given as ascending boundaries in bpm: `n` boundaries define `n + 1` zones, where zone `i`
 * covers `[boundaries[i - 1], boundaries[i])`. The first zone is open downwards, the last upwards.
 */
export type HeartRateZoneBoundaries = readonly number[];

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
 * Seconds spent in each zone (`boundaries.length + 1` entries). Each heart-rate sample is held until the next one;
 * spans longer than `maxGapS` (auto-pause, sensor dropout) count towards no zone.
 */
export function timeInZones(
  stream: ActivityStream,
  boundaries: HeartRateZoneBoundaries,
  maxGapS = RECORDING_GAP_S,
): number[] {
  const seconds = Array.from({ length: boundaries.length + 1 }, () => 0);
  if (!stream.heartRate) return seconds;
  for (const span of heldValues(stream.time, stream.heartRate, maxGapS)) {
    seconds[heartRateZone(boundaries, span.value)]! += span.endS - span.startS;
  }
  return seconds;
}
