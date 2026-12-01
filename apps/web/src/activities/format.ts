import type { ActivityRow } from './model';

// Metric units in the page's language (`de`: "68,4 km", `en`: "68.4 km"): the profile has no unit setting yet.

const isSwim = (sport: ActivityRow['sport']) => sport === 'swim_pool' || sport === 'swim_open_water';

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

/** A pace: `4:38 /km` or `1:55 /100 m`. */
export const formatPace = ({ unitM, seconds }: NonNullable<ActivityRow['pace']>) =>
  `${formatClock(seconds)} /${unitM === 1000 ? 'km' : `${unitM} m`}`;

/** The activity's start, `Sun, 29 Nov · 16:30`, in `timeZone`. */
export function formatStart(startedAt: string, locale: string, timeZone: string): string {
  const date = new Date(startedAt);
  const day = new Intl.DateTimeFormat(locale, { timeZone, weekday: 'short', day: 'numeric', month: 'short' });
  const time = new Intl.DateTimeFormat(locale, { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return `${day.format(date)} · ${time.format(date)}`;
}
