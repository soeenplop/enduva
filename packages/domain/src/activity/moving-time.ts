import { cumulativeDistance, fillGaps, valueAt, type ActivityStream, type EnduranceSport } from './stream.js';

/**
 * Speed in m/s below which an athlete counts as stopped. Each value sits well below the slowest sustained
 * movement of the sport (a walking break in a run, a steep hike, a slow uphill on a bike, an easy swim) and
 * above what filtered GPS drift produces while standing still.
 */
export const MOVING_SPEED_THRESHOLD_MPS: Readonly<Record<EnduranceSport, number>> = {
  run: 0.5,
  hike: 0.3,
  ride: 1,
  swim_pool: 0.2,
  swim_open_water: 0.2,
  other: 0.3,
};

/**
 * Width of the centred window used to estimate speed. A single 1 Hz step is too noisy (filtered GPS advances in
 * bursts), so speed is the distance covered within ±5 s. Stops shorter than about half the window are not
 * detected, and the edges of a longer stop are blurred by up to a few seconds.
 */
export const MOVING_WINDOW_S = 10;

export interface MovingTimeOptions {
  /** Stopped below this speed, e.g. `MOVING_SPEED_THRESHOLD_MPS[sport]`. */
  readonly minSpeedMps: number;
  readonly windowS?: number;
}

/**
 * Whether the athlete was moving during each interval between consecutive samples (`time.length - 1` entries).
 *
 * - With a distance (device or GPS), an interval is moving when the speed over a centred window around its midpoint
 *   reaches `minSpeedMps`. A recording gap (no samples, e.g. auto-pause) is judged by its own average speed instead,
 *   so an auto-pause counts as stopped and a GPS dropout while running counts as moving.
 * - Without a distance, the device's `speed` column is used, sample-and-hold.
 * - With neither (e.g. a gym session), every interval counts as moving.
 */
export function movingIntervals(stream: ActivityStream, options: MovingTimeOptions): boolean[] {
  const { time } = stream;
  const { minSpeedMps, windowS = MOVING_WINDOW_S } = options;
  const intervals = Math.max(0, time.length - 1);
  const distance = cumulativeDistance(stream);
  if (distance) {
    const half = windowS / 2;
    return Array.from({ length: intervals }, (_, i) => {
      const t0 = time[i]!;
      const t1 = time[i + 1]!;
      const dt = t1 - t0;
      if (dt >= windowS) return (distance[i + 1]! - distance[i]!) / dt >= minSpeedMps;
      const mid = (t0 + t1) / 2;
      const from = Math.max(time[0]!, mid - half);
      const to = Math.min(time[time.length - 1]!, mid + half);
      return valueAt(time, distance, to) - valueAt(time, distance, from) >= minSpeedMps * (to - from);
    });
  }
  const speed = stream.speed ? fillGaps(time, stream.speed) : null;
  return Array.from({ length: intervals }, (_, i) => (speed ? speed[i]! >= minSpeedMps : true));
}

/** Seconds spent moving between `time[0]` and the last sample. */
export function movingTime(stream: ActivityStream, options: MovingTimeOptions): number {
  const moving = movingIntervals(stream, options);
  let total = 0;
  moving.forEach((isMoving, i) => {
    if (isMoving) total += stream.time[i + 1]! - stream.time[i]!;
  });
  return total;
}

/** Seconds between the first and the last sample, including pauses. */
export function elapsedTime(stream: ActivityStream): number {
  const { time } = stream;
  return time.length > 0 ? time[time.length - 1]! - time[0]! : 0;
}
