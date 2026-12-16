import { describe, expect, it } from 'vitest';
import {
  formatClock,
  formatDistance,
  formatElevation,
  formatHours,
  formatPace,
  formatSpeed,
} from '../src/activities/format';
import { type ActivityRow, byDay, totals } from '../src/activities/model';
import {
  addDays,
  addMonths,
  dayOf,
  daysBetween,
  isDay,
  isMonth,
  isoWeekOf,
  offsetAt,
  startOfDay,
  weekStart,
} from '../src/activities/time';

const row = (overrides: Partial<ActivityRow>): ActivityRow => ({
  id: crypto.randomUUID(),
  sport: 'run',
  subType: null,
  title: null,
  startedAt: '2026-11-29T15:30:00Z',
  durationS: 3600,
  movingTimeS: null,
  distanceM: null,
  elevationGainM: null,
  avgHeartRate: null,
  avgSpeedMps: null,
  pace: null,
  rpe: null,
  source: 'healthkit',
  device: null,
  createdAt: '2026-11-29T17:00:00Z',
  ...overrides,
});

describe('days', () => {
  it('checks days and months', () => {
    expect(isDay('2026-11-30')).toBe(true);
    expect(isDay('2026-02-30')).toBe(false);
    expect(isDay('2026-11-3')).toBe(false);
    expect(isMonth('2026-12')).toBe(true);
    expect(isMonth('2026-13')).toBe(false);
  });

  it('steps days, weeks and months', () => {
    expect(addDays('2026-11-29', 1)).toBe('2026-11-30');
    expect(addDays('2024-03-01', -1)).toBe('2024-02-29');
    expect(weekStart('2026-11-29')).toBe('2026-11-23');
    expect(weekStart('2026-11-30')).toBe('2026-11-30');
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(addMonths('2026-01', -1)).toBe('2025-12');
    expect(daysBetween('2026-11-29', '2026-12-02')).toEqual(['2026-11-29', '2026-11-30', '2026-12-01']);
  });

  it.each([
    ['2026-11-29', 48],
    ['2026-11-30', 49],
    ['2027-01-01', 53],
    ['2024-12-30', 1],
  ])('%s is in ISO week %i', (day, week) => {
    expect(isoWeekOf(day)).toBe(week);
  });

  it('starts every day of every zone at its earliest instant', () => {
    // Every IANA zone, for years with many clock changes: a day starts on its date, and 1 ms earlier is the day before.
    // The days around each change of the zone's offset (sampled at UTC noon) are all checked, the others weekly.
    const check = (zone: string, day: string, scan = false) => {
      const start = startOfDay(day, zone);
      expect(dayOf(start, zone), `${zone} ${day}`).toBe(day);
      expect(dayOf(new Date(start.getTime() - 1), zone), `${zone} ${day}`).toBe(addDays(day, -1));
      // Around a change, no minute of the 90 before is already on that date (a repeated midnight's first one).
      if (scan)
        for (let minute = 1; minute <= 90; minute++)
          expect(dayOf(new Date(start.getTime() - minute * 60_000), zone), `${zone} ${day} −${minute} min`).not.toBe(
            day,
          );
    };
    for (const zone of Intl.supportedValuesOf('timeZone'))
      for (const year of [2009, 2024, 2026]) {
        let previous = Number.NaN;
        for (let day = `${year}-01-01`, n = 0; day < `${year + 1}-01-01`; day = addDays(day, 1), n++) {
          const offset = offsetAt(Date.parse(`${day}T12:00:00Z`), zone);
          if (offset !== previous) for (const d of [-1, 0, 1]) check(zone, addDays(day, d), true);
          else if (n % 7 === 0) check(zone, day);
          previous = offset;
        }
      }
  }, 60_000);

  it('finds the day of an instant in a time zone', () => {
    expect(dayOf('2026-11-29T23:30:00Z', 'Europe/Berlin')).toBe('2026-11-30');
    expect(dayOf('2026-11-29T23:30:00Z', 'America/New_York')).toBe('2026-11-29');
  });

  it.each([
    ['2026-11-30', 'Europe/Berlin', '2026-11-29T23:00:00.000Z'],
    ['2026-07-01', 'Europe/Berlin', '2026-06-30T22:00:00.000Z'],
    // The days of the daylight-saving changes, which happen later in the night.
    ['2026-03-29', 'Europe/Berlin', '2026-03-28T23:00:00.000Z'],
    ['2026-10-25', 'Europe/Berlin', '2026-10-24T22:00:00.000Z'],
    ['2026-11-01', 'America/New_York', '2026-11-01T04:00:00.000Z'],
    ['2026-11-30', 'Asia/Kolkata', '2026-11-29T18:30:00.000Z'],
    ['2026-11-30', 'UTC', '2026-11-30T00:00:00.000Z'],
    // Zones that change their clocks at midnight: the skipped midnight starts the day at 01:00, and after a repeated
    // hour (24:00 back to 23:00) the day starts at the second, real midnight.
    ['2024-09-08', 'America/Santiago', '2024-09-08T04:00:00.000Z'],
    ['2024-04-07', 'America/Santiago', '2024-04-07T04:00:00.000Z'],
    ['2024-03-31', 'Asia/Beirut', '2024-03-30T22:00:00.000Z'],
    ['2024-10-27', 'Asia/Beirut', '2024-10-26T22:00:00.000Z'],
    // Back from 00:01 to 23:01: midnight happens twice, and the day starts at the first one.
    ['2009-11-01', 'America/St_Johns', '2009-11-01T02:30:00.000Z'],
  ])('%s starts in %s at %s', (day, zone, instant) => {
    const start = startOfDay(day, zone);
    expect(start.toISOString()).toBe(instant);
    // The first instant of the day: the one before it is still the day before.
    expect(dayOf(start, zone)).toBe(day);
    expect(dayOf(new Date(start.getTime() - 1), zone)).toBe(addDays(day, -1));
  });
});

describe('totals', () => {
  const zone = 'Europe/Berlin';
  const rows = [
    row({ startedAt: '2026-11-23T06:00:00Z', distanceM: 8200, movingTimeS: 2500, elevationGainM: 40 }),
    // Sunday 23:30 UTC is already Monday in Berlin: next week.
    row({ startedAt: '2026-11-29T23:30:00Z', distanceM: 5000, durationS: 1800 }),
    row({ sport: 'swim_pool', startedAt: '2026-11-27T06:10:00Z', distanceM: 2200, durationS: 2530 }),
    row({ startedAt: '2026-11-22T10:00:00Z', distanceM: 11_600, durationS: 11_640, elevationGainM: 780 }),
  ];

  it('sums the activities of a week in the time zone', () => {
    expect(totals(rows, '2026-11-23', '2026-11-30', zone)).toEqual({
      count: 2,
      distanceM: 10_400,
      durationS: 2500 + 2530,
      elevationGainM: 40,
    });
  });

  it('is zero for a range without activities', () => {
    expect(totals(rows, '2026-12-01', '2027-01-01', zone)).toEqual({
      count: 0,
      distanceM: 0,
      durationS: 0,
      elevationGainM: 0,
    });
  });

  it('groups by local day in start order', () => {
    const days = byDay([rows[1]!, rows[0]!, row({ startedAt: '2026-11-23T05:00:00Z' })], zone);
    expect([...days.keys()]).toEqual(['2026-11-23', '2026-11-30']);
    expect(days.get('2026-11-23')?.map((r) => r.startedAt)).toEqual(['2026-11-23T05:00:00Z', '2026-11-23T06:00:00Z']);
  });
});

describe('format', () => {
  it.each([
    ['de', 68_420, 'run', '68,4 km'],
    ['en', 68_420, 'ride', '68.4 km'],
    ['de', 2200, 'swim_pool', '2.200 m'],
    ['en', 2200, 'swim_open_water', '2,200 m'],
  ] as const)('%s: %i m of %s is %s', (locale, metres, sport, text) => {
    expect(formatDistance(metres, locale, sport)).toBe(text);
  });

  it('formats elevation, speed and times', () => {
    expect(formatElevation(1140.4, 'de')).toBe('1.140 m');
    expect(formatSpeed(8.444, 'en')).toBe('30.4 km/h');
    expect(formatClock(3948)).toBe('1:05:48');
    expect(formatClock(2530)).toBe('42:10');
    expect(formatHours(24_120, 'en')).toBe('6 h 42 min');
    expect(formatHours(2530, 'de')).toBe('42 min');
    expect(formatPace({ unitM: 1000, seconds: 278 })).toBe('4:38 min/km');
    expect(formatPace({ unitM: 100, seconds: 115 })).toBe('1:55 min/100 m');
  });
});
