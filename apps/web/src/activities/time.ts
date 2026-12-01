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

const partsFormat = new Map<string, Intl.DateTimeFormat>();
/** The wall-clock fields of `instant` in `timeZone`. */
function wallClock(instant: Date, timeZone: string) {
  let format = partsFormat.get(timeZone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    partsFormat.set(timeZone, format);
  }
  const parts = Object.fromEntries(format.formatToParts(instant).map((p) => [p.type, p.value]));
  return {
    day: `${parts['year']}-${parts['month']}-${parts['day']}`,
    utc: Date.UTC(
      Number(parts['year']),
      Number(parts['month']) - 1,
      Number(parts['day']),
      Number(parts['hour']),
      Number(parts['minute']),
      Number(parts['second']),
    ),
  };
}

/** The calendar day `instant` falls on in `timeZone`. */
export const dayOf = (instant: Date | string, timeZone: string): Day => wallClock(new Date(instant), timeZone).day;

/**
 * The instant local midnight of `day` is in `timeZone`: the zone's offset at a guess, then once more at the result,
 * which settles every daylight-saving change that isn't at midnight itself.
 */
export function startOfDay(day: Day, timeZone: string): Date {
  const wall = toUtc(day).getTime();
  let instant = wall;
  for (let i = 0; i < 2; i++) instant = wall - (wallClock(new Date(instant), timeZone).utc - instant);
  return new Date(instant);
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
