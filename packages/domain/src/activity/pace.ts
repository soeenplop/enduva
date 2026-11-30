/** Distance units for splits and pace, in metres. */
export const KILOMETRE_M = 1000;
export const MILE_M = 1609.344;
/** Swim pace is given per 100 m, or per 100 yd in yard pools. */
export const HUNDRED_METRES_M = 100;
export const HUNDRED_YARDS_M = 91.44;

/** Average speed in m/s, or `null` when no time has passed. */
export function speedMps(distanceM: number, durationS: number): number | null {
  return durationS > 0 ? distanceM / durationS : null;
}

/**
 * Pace in seconds per `unitM` metres (e.g. `KILOMETRE_M` for s/km, `HUNDRED_METRES_M` for swim pace), or `null`
 * when no distance was covered. Pass moving time to get the pace shown on splits and summaries.
 */
export function paceSecondsPer(unitM: number, distanceM: number, durationS: number): number | null {
  return distanceM > 0 ? (durationS / distanceM) * unitM : null;
}

/** Converts a speed in m/s to a pace in seconds per `unitM`, or `null` for a standstill. */
export function speedToPace(speed: number, unitM: number): number | null {
  return speed > 0 ? unitM / speed : null;
}

/** Converts a pace in seconds per `unitM` to a speed in m/s, or `null` for a non-positive pace. */
export function paceToSpeed(paceS: number, unitM: number): number | null {
  return paceS > 0 ? unitM / paceS : null;
}
