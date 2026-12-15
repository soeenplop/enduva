import { HUNDRED_METRES_M, KILOMETRE_M, paceSecondsPer, speedMps, speedToPace } from '@enduva/domain';
import type { ActivityRow } from './model';

// Metric units in the page's language (`de`: "68,4 km", `en`: "68.4 km"): the profile has no unit setting yet.

const isSwim = (sport: ActivityRow['sport']) => sport === 'swim_pool' || sport === 'swim_open_water';

/** Rides and other sports (padel, rowing …) show a speed in km/h, not a pace. */
export const showsSpeed = (sport: ActivityRow['sport']): boolean => sport === 'ride' || sport === 'other';

/** Pace reference distance per sport, or `null` for sports that show speed in km/h (`showsSpeed`). */
export const paceUnitM = (sport: ActivityRow['sport']): number | null =>
  showsSpeed(sport) ? null : isSwim(sport) ? HUNDRED_METRES_M : KILOMETRE_M;

const number = (locale: string, unit: string, digits: number) =>
  new Intl.NumberFormat(locale, { style: 'unit', unit, maximumFractionDigits: digits, minimumFractionDigits: digits });

/** Kilometres with one decimal; a swim in whole metres. */
export const formatDistance = (metres: number, locale: string, sport?: ActivityRow['sport']) =>
  sport !== undefined && isSwim(sport)
    ? number(locale, 'meter', 0).format(metres)
    : number(locale, 'kilometer', 1).format(metres / 1000);

/** Elevation gain in whole metres. */
export const formatElevation = (metres: number, locale: string) => number(locale, 'meter', 0).format(metres);

/** Speed in km/h with one decimal. */
export const formatSpeed = (mps: number, locale: string) => number(locale, 'kilometer-per-hour', 1).format(mps * 3.6);

/** Cadence with sport-appropriate unit (`spm` for run/hike, `rpm` for ride). */
export function formatCadence(cadence: number, sport: ActivityRow['sport']): string {
  const rounded = Math.round(cadence);
  if (sport === 'ride') return `${rounded} rpm`;
  if (sport === 'run' || sport === 'hike') return `${rounded} spm`;
  return String(rounded);
}

/** Active energy in whole kilocalories. */
export const formatEnergy = (kcal: number, locale: string) =>
  `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Math.round(kcal))} kcal`;

const pad = (n: number) => String(n).padStart(2, '0');

/** A stopwatch time: `1:05:48`, or `42:10` under an hour. */
export function formatClock(seconds: number): string {
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/** A total time: `6 h 42 min`, or `42 min` under an hour. */
export function formatHours(seconds: number, locale: string): string {
  const minutes = Math.round(seconds / 60);
  const h = Math.floor(minutes / 60);
  const integer = new Intl.NumberFormat(locale);
  return h > 0 ? `${integer.format(h)} h ${minutes % 60} min` : `${minutes} min`;
}

/** A pace: `4:38 min/km` or `1:55 min/100 m`. */
export const formatPace = ({ unitM, seconds }: NonNullable<ActivityRow['pace']>) =>
  `${formatClock(seconds)} min/${unitM === 1000 ? 'km' : `${unitM} m`}`;

/** Formats pace (or speed for rides) from a normalized speed in m/s. */
export function formatSpeedForSport(mps: number, sport: ActivityRow['sport'], locale: string): string | null {
  if (!Number.isFinite(mps) || mps <= 0) return null;
  const unitM = paceUnitM(sport);
  if (unitM === null) return formatSpeed(mps, locale);
  const paceS = speedToPace(mps, unitM);
  return paceS !== null && Number.isFinite(paceS) && paceS > 0 ? formatPace({ unitM, seconds: paceS }) : null;
}

/** Formats pace (or speed for rides) from a segment's distance and moving/elapsed duration. */
export function formatSegmentPace(
  distanceM: number,
  durationS: number,
  sport: ActivityRow['sport'],
  locale: string,
): string | null {
  const unitM = paceUnitM(sport);
  if (unitM === null) {
    const speed = speedMps(distanceM, durationS);
    return speed !== null && speed > 0 ? formatSpeed(speed, locale) : null;
  }
  const paceS = paceSecondsPer(unitM, distanceM, durationS);
  return paceS !== null && Number.isFinite(paceS) && paceS > 0 ? formatPace({ unitM, seconds: paceS }) : null;
}

/** The activity's start, `Sun, 29 Nov · 16:30`, in `timeZone`. */
export function formatStart(startedAt: string, locale: string, timeZone: string): string {
  const date = new Date(startedAt);
  const day = new Intl.DateTimeFormat(locale, { timeZone, weekday: 'short', day: 'numeric', month: 'short' });
  const time = new Intl.DateTimeFormat(locale, { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return `${day.format(date)} · ${time.format(date)}`;
}

/** Full activity start for the detail header, `Sunday, 29 November · 16:30`, in `timeZone`. */
export function formatFullStart(startedAt: string, locale: string, timeZone: string): string {
  const date = new Date(startedAt);
  const day = new Intl.DateTimeFormat(locale, { timeZone, weekday: 'long', day: 'numeric', month: 'long' });
  const time = new Intl.DateTimeFormat(locale, { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return `${day.format(date)} · ${time.format(date)}`;
}
