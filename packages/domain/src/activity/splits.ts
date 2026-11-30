import { movingIntervals, type MovingTimeOptions } from './moving-time.js';
import { cumulativeDistance, heldValues, valueAt, type ActivityStream, type TimeRange } from './stream.js';

/** Summary of one split or lap, matching `activity_laps`. Derive pace with `paceSecondsPer(unit, distanceM, movingS)`. */
export interface Segment extends TimeRange {
  /** Zero-based position within its list. */
  readonly index: number;
  readonly elapsedS: number;
  readonly movingS: number;
  readonly distanceM: number;
  /** Time-weighted average (sample-and-hold, recording gaps excluded), or `null` without heart rate data. */
  readonly avgHeartRateBpm: number | null;
  readonly maxHeartRateBpm: number | null;
}

const overlap = (a: TimeRange, startS: number, endS: number): number =>
  Math.max(0, Math.min(a.endS, endS) - Math.max(a.startS, startS));

/**
 * Summarises arbitrary time ranges, e.g. device laps or pool lengths. Ranges may leave out time (rest between
 * lengths) and boundaries may fall between samples: distance is interpolated, and moving time and heart rate are
 * weighted by how much of each sample interval lies inside the range.
 */
export function summarizeRanges(
  stream: ActivityStream,
  ranges: readonly TimeRange[],
  options: MovingTimeOptions,
): Segment[] {
  const { time } = stream;
  const distance = cumulativeDistance(stream);
  const moving = movingIntervals(stream, options);
  const heartRate = stream.heartRate ?? [];
  const held = heldValues(time, heartRate);
  return ranges.map((range, index) => {
    let movingS = 0;
    moving.forEach((isMoving, i) => {
      if (isMoving) movingS += overlap(range, time[i]!, time[i + 1]!);
    });
    let weighted = 0;
    let weight = 0;
    let max: number | null = null;
    for (const span of held) {
      const w = overlap(range, span.startS, span.endS);
      weighted += span.value * w;
      weight += w;
      // A held value that counts towards the average also counts towards the maximum.
      if (w > 0 && (max === null || span.value > max)) max = span.value;
    }
    time.forEach((t, i) => {
      const hr = heartRate[i] ?? null;
      if (hr !== null && t >= range.startS && t <= range.endS && (max === null || hr > max)) max = hr;
    });
    return {
      index,
      startS: range.startS,
      endS: range.endS,
      elapsedS: range.endS - range.startS,
      movingS,
      distanceM: distance ? valueAt(time, distance, range.endS) - valueAt(time, distance, range.startS) : 0,
      avgHeartRateBpm: weight > 0 ? weighted / weight : null,
      maxHeartRateBpm: max,
    };
  });
}

/**
 * Splits an activity every `splitM` metres (`KILOMETRE_M`, `MILE_M`). The moment a boundary is crossed is
 * interpolated linearly between the two samples around it, so splits don't jitter with the sample rate. A pause
 * on a boundary belongs to the next split, and a pause at the very end to the last one. The remainder after the
 * last full split becomes a shorter final split. Returns no splits without distance data.
 */
export function splitsByDistance(stream: ActivityStream, splitM: number, options: MovingTimeOptions): Segment[] {
  const { time } = stream;
  const distance = cumulativeDistance(stream);
  if (!distance || time.length < 2 || splitM <= 0) return [];
  const start = distance[0]!;
  const total = distance[distance.length - 1]! - start;
  const boundaries = [time[0]!];
  let i = 0;
  for (let k = 1; k * splitM <= total; k++) {
    const target = start + k * splitM;
    while (distance[i + 1]! < target) i++;
    const d0 = distance[i]!;
    const d1 = distance[i + 1]!;
    const f = d1 > d0 ? (target - d0) / (d1 - d0) : 0;
    boundaries.push(time[i]! + f * (time[i + 1]! - time[i]!));
  }
  const end = time[time.length - 1]!;
  const full = boundaries.length - 1;
  if (end > boundaries[full]!) {
    // Remaining distance becomes a shorter final split; a pause after the last full split, with no distance left,
    // belongs to that split so the splits always add up to the elapsed time.
    if (total > full * splitM) boundaries.push(end);
    else if (full > 0) boundaries[full] = end;
  }
  const ranges = boundaries.slice(1).map((endS, k) => ({ startS: boundaries[k]!, endS }));
  return summarizeRanges(stream, ranges, options);
}
