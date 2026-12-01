// Calendar days in the user's time zone (the profile's `timeZone`), as `YYYY-MM-DD` strings. Day arithmetic runs on
// UTC dates, which have no daylight saving; only the step between a day and an instant needs the zone.

/** A calendar day, `YYYY-MM-DD`. */
export type Day = string;
/** A calendar month, `YYYY-MM`. */
export type Month = string;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;

const toUtc = (day: Day) => new Date(`${day}T00:00:00Z`);
const fromUtc = (date: Date): Day => date.toISOString().slice(0, 10);

/** Whether `value` is a real calendar day such as `2026-11-30` (not `2026-02-30`). */
export const isDay = (value: string): value is Day =>
  DAY.test(value) && !Number.isNaN(toUtc(value).getTime()) && fromUtc(toUtc(value)) === value;

export const isMonth = (value: string): value is Month => MONTH.test(value) && isDay(`${value}-01`);

const dayFormats = new Map<string, Intl.DateTimeFormat>();

/** The calendar day `instant` falls on in `timeZone`. */
export function dayOf(instant: Date | string, timeZone: string): Day {
  let format = dayFormats.get(timeZone);
  if (format === undefined) {
    // `en-CA` writes dates as YYYY-MM-DD.
    format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    dayFormats.set(timeZone, format);
  }
  return format.format(new Date(instant));
}

const clockFormats = new Map<string, Intl.DateTimeFormat>();

/** How far `timeZone`'s wall clock is ahead of UTC at `instant`, in milliseconds (whole seconds). */
export function offsetAt(instant: number, timeZone: string): number {
  let format = clockFormats.get(timeZone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    clockFormats.set(timeZone, format);
  }
  const part = Object.fromEntries(format.formatToParts(instant).map((p) => [p.type, Number(p.value)]));
  const wall = Date.UTC(part['year']!, part['month']! - 1, part['day'], part['hour'], part['minute'], part['second']);
  return wall - Math.floor(instant / 1000) * 1000;
}

const HOUR = 3_600_000;

/**
 * The earliest instant whose local date in `timeZone` is `day`. Usually local midnight; where the clock goes back
 * across midnight (America/St_Johns, Nov 2009) midnight happens twice and the first one counts; where midnight is
 * skipped (America/Santiago, Asia/Beirut) the day starts at the end of the jump.
 */
export function startOfDay(day: Day, timeZone: string): Date {
  const wall = toUtc(day).getTime();
  // Each offset the zone has around the day gives a candidate midnight; a real one shows 00:00:00 on its own clock.
  const offsets = new Set([-24, -12, 0, 12, 24].map((h) => offsetAt(wall + h * HOUR, timeZone)));
  const midnights = [...offsets]
    .map((offset) => wall - offset)
    .filter((instant) => offsetAt(instant, timeZone) === wall - instant)
    .sort((a, b) => a - b);
  if (midnights[0] !== undefined) return new Date(midnights[0]);
  // No local midnight: the first instant of the day, by bisection. Around a skipped midnight the local date only
  // moves forward, and 15 hours either side of UTC midnight are the day before and the day itself (offsets ≤ ±14 h).
  let before = wall - 15 * HOUR;
  let from = wall + 15 * HOUR;
  // Zone transitions fall on whole seconds.
  while (from - before > 1000) {
    const mid = before + Math.floor((from - before) / 2000) * 1000;
    if (dayOf(new Date(mid), timeZone) < day) before = mid;
    else from = mid;
  }
  return new Date(from);
}

export const addDays = (day: Day, days: number): Day => {
  const date = toUtc(day);
  date.setUTCDate(date.getUTCDate() + days);
  return fromUtc(date);
};

/** The Monday of the ISO week `day` is in. */
export const weekStart = (day: Day): Day => addDays(day, -((toUtc(day).getUTCDay() + 6) % 7));

export const monthOf = (day: Day): Month => day.slice(0, 7);
export const firstDay = (month: Month): Day => `${month}-01`;

export const addMonths = (month: Month, months: number): Month => {
  const date = toUtc(firstDay(month));
  date.setUTCMonth(date.getUTCMonth() + months);
  return monthOf(fromUtc(date));
};

/** The days from `from` up to and excluding `to`. */
export function daysBetween(from: Day, to: Day): Day[] {
  const days: Day[] = [];
  for (let day = from; day < to; day = addDays(day, 1)) days.push(day);
  return days;
}

/** A `Day` as a UTC date, for formatting it with `timeZone: 'UTC'`. */
export const dayDate = toUtc;

/** The ISO 8601 week number of `day`: the week belongs to the year of its Thursday. */
export function isoWeekOf(day: Day): number {
  const thursday = toUtc(addDays(weekStart(day), 3));
  return 1 + Math.floor((thursday.getTime() - Date.UTC(thursday.getUTCFullYear(), 0, 1)) / (7 * 86_400_000));
}
