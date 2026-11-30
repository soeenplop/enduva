import { describe, expect, it } from 'vitest';
import { isoWeek } from '../src/components/Today';

describe('isoWeek', () => {
  it.each([
    ['2026-11-29', 48],
    ['2026-11-30', 49],
    ['2026-01-01', 1],
    ['2027-01-01', 53],
    ['2024-12-30', 1],
    ['2021-01-03', 53],
  ])('%s is in week %i', (iso, week) => {
    const [y, mo, d] = iso.split('-').map(Number) as [number, number, number];
    expect(isoWeek(new Date(y, mo - 1, d))).toBe(week);
  });
});
