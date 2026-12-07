import { describe, expect, it } from 'vitest';

import { BODY_TREND_TIME_CONSTANT_DAYS, smoothBodyTrend } from '../src/index.js';

const series = (start: string, values: readonly number[]) =>
  values.map((value, i) => ({ date: new Date(Date.parse(start) + i * 86_400_000).toISOString().slice(0, 10), value }));

describe('smoothBodyTrend', () => {
  it('is empty without values and starts at the first value', () => {
    expect(smoothBodyTrend([])).toEqual([]);
    expect(smoothBodyTrend([{ date: '2026-12-01', value: 80 }])).toEqual([
      { date: '2026-12-01', value: 80, trend: 80 },
    ]);
  });

  it('moves 10 % of the way per daily value', () => {
    const trend = smoothBodyTrend(series('2026-12-01', [80, 81, 79])).map((p) => p.trend);
    expect(trend[0]).toBe(80);
    expect(trend[1]).toBeCloseTo(80.1, 10);
    expect(trend[2]).toBeCloseTo(80.1 + 0.1 * (79 - 80.1), 10);
  });

  it('weighs a value after a gap like the daily steps it stands for', () => {
    const [, after] = smoothBodyTrend([
      { date: '2026-12-01', value: 80 },
      { date: '2026-12-04', value: 70 },
    ]);
    expect(after!.trend).toBeCloseTo(80 - (1 - 0.9 ** 3) * 10, 10);
  });

  it('smooths noise around a steady loss', () => {
    // 0.1 kg a day down, ± 0.8 kg of daily noise.
    const values = Array.from({ length: 60 }, (_, i) => 85 - 0.1 * i + (i % 2 === 0 ? 0.8 : -0.8));
    const points = smoothBodyTrend(series('2026-10-01', values));
    const swings = (pick: (p: (typeof points)[number]) => number) =>
      points.slice(31).reduce((max, p, i) => Math.max(max, Math.abs(pick(p) - pick(points[30 + i]!))), 0);
    expect(swings((p) => p.trend)).toBeLessThan(0.3);
    expect(swings((p) => p.value)).toBeGreaterThan(1.5);
    // It lags the true line by about τ days' worth of loss.
    expect(points.at(-1)!.trend).toBeCloseTo(85 - 0.1 * 59 + 0.1 * BODY_TREND_TIME_CONSTANT_DAYS, 0);
  });

  it('refuses days out of order or twice', () => {
    expect(() => smoothBodyTrend(series('2026-12-02', [80]).concat(series('2026-12-01', [81])))).toThrow(RangeError);
    expect(() => smoothBodyTrend(series('2026-12-01', [80]).concat(series('2026-12-01', [81])))).toThrow(RangeError);
  });
});
