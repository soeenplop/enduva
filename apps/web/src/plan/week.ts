// Calendar arithmetic of the plan calendar (task 4.3) on local days (`YYYY-MM-DD`), in UTC so no time zone shifts a day.

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const parse = (day: string) => new Date(`${day}T00:00:00Z`);
const format = (date: Date) => date.toISOString().slice(0, 10);

/**
 * True for a real calendar day in `YYYY-MM-DD` form in the years 1000–9998, so its week and the weeks around it stay
 * four-digit days (year 0 would start in year -1, 9999 end in 10000).
 */
export function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !DAY.test(value)) return false;
  const year = Number(value.slice(0, 4));
  if (year < 1000 || year > 9998) return false;
  const date = parse(value);
  return !Number.isNaN(date.getTime()) && format(date) === value;
}

/** `day` plus `days` (negative goes back). */
export function addDays(day: string, days: number): string {
  const date = parse(day);
  date.setUTCDate(date.getUTCDate() + days);
  return format(date);
}

/** The Monday of `day`'s ISO week. */
export const mondayOf = (day: string): string => addDays(day, -((parse(day).getUTCDay() + 6) % 7));

/**
 * A day of the week `weeks` weeks from the one starting on `monday` that `isDay` accepts, as the `?week=` to link to,
 * or undefined past the supported years: the calendar stops at its first and last week instead of falling back to the
 * current one (#604).
 */
export function neighbourWeek(monday: string, weeks: number): string | undefined {
  const target = addDays(monday, 7 * weeks);
  return weekDays(target).find(isDay);
}

/** The seven days of the week starting on `monday`. */
export const weekDays = (monday: string): string[] => Array.from({ length: 7 }, (_, i) => addDays(monday, i));

/** Today in the browser's time zone. */
export function localToday(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** A day as the page shows it, e.g. "Mon, 7 Dec", in `locale`. */
export const dayLabel = (day: string, locale: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(parse(day));

export { weekStartOf as calendarStart } from '@enduva/domain';
