// Pace and speed as athletes read them (#665): models get m/s conversions wrong and must never show m/s, so the
// context carries `6:16 min/km` (swims `1:55 min/100 m`) or km/h for rides and other sports, as the apps show them.
import { HUNDRED_METRES_M, KILOMETRE_M, speedToPace } from '@enduva/domain';

import { round } from './round.js';

/** A pace for pace sports, a speed in km/h for rides and other sports (padel, rowing …). */
export type PaceOrSpeed = { readonly pace: string | null } | { readonly speedKmh: number | null };

const isSwim = (sport: string) => sport === 'swim_pool' || sport === 'swim_open_water';
/** Rides and other sports show a speed in km/h, as in the apps. */
const showsSpeed = (sport: string) => sport === 'ride' || sport === 'other';

/** `mps` as `m:ss min/km`, or `m:ss min/100 m` with `per100m`; null without a positive speed. */
export function formatPace(mps: number | null | undefined, per100m = false): string | null {
  const paceS = mps === null || mps === undefined ? null : speedToPace(mps, per100m ? HUNDRED_METRES_M : KILOMETRE_M);
  if (paceS === null || !Number.isFinite(paceS) || paceS <= 0) return null;
  const total = Math.round(paceS);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')} min/${per100m ? '100 m' : 'km'}`;
}

/** `mps` the way `sport` shows it: `{ pace }` or `{ speedKmh }`. */
export function paceOrSpeed(sport: string, mps: number | null | undefined): PaceOrSpeed {
  if (showsSpeed(sport)) return { speedKmh: round(mps === null || mps === undefined ? null : mps * 3.6, 1) };
  return { pace: formatPace(mps, isSwim(sport)) };
}
