/**
 * Activity sports (`activities.sport`). `other` covers every other HealthKit workout type (padel, tennis, HIIT …,
 * kept as the subtype): it carries heart-rate or RPE load but no pace- or distance-based metrics.
 */
export type EnduranceSport = 'run' | 'ride' | 'hike' | 'swim_pool' | 'swim_open_water' | 'other';

/** A part of an activity between two time offsets, e.g. a lap, a pool length or a split. */
export interface TimeRange {
  readonly startS: number;
  readonly endS: number;
}

/**
 * One sensor channel of an activity stream. `null` marks a missing sample (sensor dropout, no GPS fix).
 */
export type Column = readonly (number | null)[];

/**
 * A recorded activity as parallel columns, matching `activity_streams` (docs/plan/03-domain-model.md).
 *
 * - Every column has the same length as `time`. An absent column means the activity has no such sensor.
 * - Samples are resampled to 1 Hz on import, or kept per sample for low-frequency data
 *   (docs/plan/02-architecture.md → HealthKit). Functions here therefore never assume a fixed rate.
 * - A jump in `time` larger than the sample interval is a recording gap: the device auto-paused or lost
 *   the signal. No sample exists inside it.
 * - Units are SI: seconds, metres, m/s, bpm, watts; `lat`/`lng` are WGS84 degrees.
 */
export interface ActivityStream {
  /** Seconds since the activity start, strictly increasing. */
  readonly time: readonly number[];
  readonly lat?: Column;
  readonly lng?: Column;
  /** Metres above sea level (barometric or GPS). */
  readonly altitude?: Column;
  /** Cumulative distance in metres, non-decreasing, as measured by the device. */
  readonly distance?: Column;
  /** Beats per minute. */
  readonly heartRate?: Column;
  /** Metres per second, as measured by the device. */
  readonly speed?: Column;
  /** Steps per minute (run, hike) or revolutions per minute (ride). */
  readonly cadence?: Column;
  /** Watts. */
  readonly power?: Column;
}

/** Mean Earth radius (IUGG) in metres. */
const EARTH_RADIUS_M = 6_371_008.8;

/** Great-circle distance between two WGS84 points in metres (haversine formula). */
export function haversineMetres(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Fills missing samples by linear interpolation over time; leading and trailing gaps take the nearest known
 * value. Returns `null` when the column has no value at all.
 */
export function fillGaps(time: readonly number[], column: Column): number[] | null {
  const known: number[] = [];
  column.forEach((value, i) => {
    if (value !== null) known.push(i);
  });
  const first = known[0];
  if (first === undefined) return null;
  const out: number[] = [];
  let k = 0;
  for (let i = 0; i < column.length; i++) {
    while (k + 1 < known.length && known[k + 1]! <= i) k++;
    const lo = known[k]!;
    const hi = known[k + 1];
    if (i <= lo || hi === undefined) out[i] = column[lo]!;
    else {
      const f = (time[i]! - time[lo]!) / (time[hi]! - time[lo]!);
      out[i] = column[lo]! + f * (column[hi]! - column[lo]!);
    }
  }
  return out;
}

/**
 * Minimum displacement before a GPS track counts as having moved. While standing still, GPS fixes wander by a few
 * metres; summing those steps would add phantom distance. 5 m is well above the sample-to-sample jitter of a
 * consumer GPS (about 1-2 m) and is covered by a walker in under five seconds, so real movement is still counted.
 */
export const GPS_MIN_STEP_M = 5;

/**
 * Cumulative distance in metres for every sample.
 *
 * Prefers the device's `distance` column (devices filter their own GPS and use accelerometer data) when it has at
 * least one sample. Otherwise it is
 * derived from `lat`/`lng` with an anchor filter: the distance only advances once the position is at least
 * `minStepM` away from the last counted fix, which suppresses jitter while standing still. Missing samples are
 * interpolated over time. Returns `null` when neither source has a sample.
 */
export function cumulativeDistance(stream: ActivityStream, minStepM = GPS_MIN_STEP_M): number[] | null {
  const device = stream.distance ? fillGaps(stream.time, stream.distance) : null;
  if (device) return device;
  const { lat, lng } = stream;
  if (!lat || !lng) return null;
  const out: (number | null)[] = [];
  let total = 0;
  let anchor: [number, number] | null = null;
  for (let i = 0; i < stream.time.length; i++) {
    const la = lat[i] ?? null;
    const ln = lng[i] ?? null;
    if (la === null || ln === null) {
      out.push(null);
      continue;
    }
    if (anchor === null) anchor = [la, ln];
    const step = haversineMetres(anchor[0], anchor[1], la, ln);
    if (step >= minStepM) {
      total += step;
      anchor = [la, ln];
    }
    out.push(total);
  }
  return fillGaps(stream.time, out);
}

/**
 * Linearly interpolated value of a gap-free column at time offset `t`, clamped to the stream's ends.
 * `time` must be strictly increasing.
 */
export function valueAt(time: readonly number[], values: readonly number[], t: number): number {
  const last = time.length - 1;
  if (last < 0) return 0;
  if (t <= time[0]!) return values[0]!;
  if (t >= time[last]!) return values[last]!;
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (time[mid]! <= t) lo = mid;
    else hi = mid;
  }
  const f = (t - time[lo]!) / (time[hi]! - time[lo]!);
  return values[lo]! + f * (values[hi]! - values[lo]!);
}

/**
 * An interval between two samples longer than this is a recording gap (auto-pause or sensor dropout). Values such
 * as heart rate are not held across it, so it adds no time to averages or zones. 30 s tolerates the sparse heart
 * rate a watch records while swimming.
 */
export const RECORDING_GAP_S = 30;

/** A sample value held from `startS` until the next valid sample at `endS`. */
export interface HeldValue {
  readonly value: number;
  readonly startS: number;
  readonly endS: number;
}

/**
 * Sample-and-hold view of a column: each valid sample lasts until the next valid sample, skipping missing samples.
 * Spans longer than `maxGapS` are recording gaps and left out. The last valid sample has no duration.
 */
export function heldValues(time: readonly number[], column: Column, maxGapS = RECORDING_GAP_S): HeldValue[] {
  const out: HeldValue[] = [];
  let prev = -1;
  for (let i = 0; i < time.length; i++) {
    if (column[i] == null) continue;
    if (prev >= 0 && time[i]! - time[prev]! <= maxGapS) {
      out.push({ value: column[prev]!, startS: time[prev]!, endS: time[i]! });
    }
    prev = i;
  }
  return out;
}
