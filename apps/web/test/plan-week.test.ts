import { describe, expect, it } from 'vitest';
import {
  calendarStart,
  addDays,
  dayLabel,
  isDay,
  localToday,
  mondayOf,
  neighbourWeek,
  weekDays,
} from '../src/plan/week';

describe('plan calendar weeks', () => {
  it('keeps Sundays in the chosen calendar week', () => {
    expect(calendarStart('2026-12-06', 7)).toBe('2026-12-06');
    expect(calendarStart('2026-12-06', 1)).toBe('2026-11-30');
  });
  it('accepts only real calendar days', () => {
    expect(isDay('2026-12-07')).toBe(true);
    expect(isDay('2024-02-29')).toBe(true);
    expect(isDay('2026-02-29')).toBe(false);
    expect(isDay('2026-13-01')).toBe(false);
    expect(isDay('7.12.2026')).toBe(false);
    expect(isDay(undefined)).toBe(false);
    // Days whose week or neighbouring weeks leave the four-digit years.
    expect(isDay('0000-01-01')).toBe(false);
    expect(isDay('9999-12-31')).toBe(false);
    expect(isDay('1000-01-01')).toBe(true);
    expect(mondayOf('1000-01-01')).toBe('0999-12-30');
    expect(addDays('9998-12-31', 7)).toBe('9999-01-07');
  });

  it('steps to the neighbouring weeks and stops at the first and last supported week (#604)', () => {
    expect(neighbourWeek('2026-12-07', 1)).toBe('2026-12-14');
    expect(neighbourWeek('2026-12-07', -1)).toBe('2026-11-30');
    // The first week starts in 0999; its days from 1000-01-01 on are linked.
    expect(neighbourWeek('1000-01-06', -1)).toBe('1000-01-01');
    expect(mondayOf(neighbourWeek('1000-01-06', -1)!)).toBe('0999-12-30');
    expect(neighbourWeek('0999-12-30', -1)).toBeUndefined();
    // The last week ends in 9999; nothing after it.
    expect(neighbourWeek('9998-12-21', 1)).toBe('9998-12-28');
    expect(neighbourWeek('9998-12-28', 1)).toBeUndefined();
  });

  it('adds days across months, years and DST changes', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-03-28', 2)).toBe('2026-03-30');
    expect(addDays('2026-10-24', 7)).toBe('2026-10-31');
  });

  it('finds the Monday of the ISO week', () => {
    expect(mondayOf('2026-12-07')).toBe('2026-12-07');
    expect(mondayOf('2026-12-13')).toBe('2026-12-07');
    expect(mondayOf('2027-01-01')).toBe('2026-12-28');
    expect(weekDays('2026-12-28')).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
    ]);
  });

  it('reads today in local time and labels days without shifting them', () => {
    expect(localToday(new Date(2026, 0, 5, 23, 30))).toBe('2026-01-05');
    expect(dayLabel('2026-12-07', 'en-GB', { weekday: 'short', day: 'numeric', month: 'short' })).toBe('Mon 7 Dec');
  });
});
