import { fillGaps, type ActivityStream } from './stream.js';

export interface ElevationOptions {
  /**
   * Width of the centred moving average applied to altitude, in seconds. Time-based, so it works for any sample
   * rate.
   */
  readonly windowS: number;
  /**
   * A change of direction (top or bottom of a climb) only counts once the smoothed altitude has moved this far from
   * the last extreme. It filters the noise left after smoothing; climbs smaller than this are ignored.
   */
  readonly hysteresisM: number;
}

/**
 * Smoothing per altitude source, tuned on the fixture streams (test/fixtures):
 *
 * - `barometric`: barometric altimeters (watches, bike computers) are precise to well under a metre, so light
 *   smoothing keeps small rollers.
 * - `gps`: GPS altitude errors are several metres and correlated over tens of seconds, so short windows still
 *   count noise as climbing (a 30 s window overstates the hike fixture by about 20 %, 60 s by about 1 %). The
 *   price is that rollers of a few metres are partly missed.
 *
 * Use `gps` when the source is unknown (e.g. GPX files).
 */
export const ELEVATION_SMOOTHING = {
  barometric: { windowS: 10, hysteresisM: 1 },
  gps: { windowS: 60, hysteresisM: 5 },
} as const satisfies Record<string, ElevationOptions>;

export interface ElevationChange {
  readonly gainM: number;
  readonly lossM: number;
}

/**
 * Altitude with missing samples interpolated and noise reduced by a centred moving average over `windowS`
 * seconds. Returns `null` without altitude data.
 */
export function smoothAltitude(stream: ActivityStream, windowS: number): number[] | null {
  const { time } = stream;
  const altitude = stream.altitude ? fillGaps(time, stream.altitude) : null;
  if (!altitude) return null;
  const half = windowS / 2;
  const out: number[] = [];
  let lo = 0;
  let hi = 0;
  let sum = 0;
  for (let i = 0; i < time.length; i++) {
    const t = time[i]!;
    while (hi < time.length && time[hi]! <= t + half) sum += altitude[hi++]!;
    while (time[lo]! < t - half) sum -= altitude[lo++]!;
    out.push(sum / (hi - lo));
  }
  return out;
}

/**
 * Total ascent and descent of an altitude series with hysteresis: while climbing, every new high counts at once;
 * a descent only starts counting once the altitude has dropped `hysteresisM` below the last high (and vice versa).
 * Until the first direction is established, the lowest and highest values so far serve as references, so a climb
 * that starts after an initial dip is measured from the bottom of the dip. Monotonic climbs are counted in full,
 * while wiggles smaller than the threshold add nothing.
 */
export function gainLoss(altitude: readonly number[], hysteresisM: number): ElevationChange {
  let gainM = 0;
  let lossM = 0;
  const first = altitude[0];
  if (first === undefined) return { gainM, lossM };
  let ref = first;
  let low = first;
  let high = first;
  let direction: 'up' | 'down' | null = null;
  for (const value of altitude) {
    if (direction === null) {
      low = Math.min(low, value);
      high = Math.max(high, value);
      if (value - low >= hysteresisM && value - low > 0) {
        gainM += value - low;
        ref = value;
        direction = 'up';
      } else if (high - value >= hysteresisM && high - value > 0) {
        lossM += high - value;
        ref = value;
        direction = 'down';
      }
      continue;
    }
    const delta = value - ref;
    if (delta > 0 && (direction === 'up' || delta >= hysteresisM)) {
      gainM += delta;
      ref = value;
      direction = 'up';
    } else if (delta < 0 && (direction === 'down' || -delta >= hysteresisM)) {
      lossM -= delta;
      ref = value;
      direction = 'down';
    }
  }
  return { gainM, lossM };
}

/** Elevation gain and loss of a stream after smoothing, or `null` without altitude data. */
export function elevationChange(
  stream: ActivityStream,
  options: ElevationOptions = ELEVATION_SMOOTHING.gps,
): ElevationChange | null {
  const smoothed = smoothAltitude(stream, options.windowS);
  return smoothed ? gainLoss(smoothed, options.hysteresisM) : null;
}
