import { expect, test } from 'vitest';

import {
  dailyLoadSeries,
  decayFactor,
  loadBreakdown,
  sessionLoad,
  type ActivityStream,
  type DatedLoad,
  type LoadSession,
} from '../src/index.js';

const at = (date: string, load: number): DatedLoad => ({
  date,
  load,
  method: 'hrtss',
  sport: 'run',
  isEstimate: false,
});

test('EWMA factors for 42 and 7 days are 1/τ (TrainingPeaks, HealthFit)', () => {
  expect(decayFactor(42)).toBe(1 / 42);
  expect(decayFactor(7)).toBe(1 / 7);
});

test('one session of 100: CTL and ATL rise by their factors, TSB drops from the next day', () => {
  const series = dailyLoadSeries([at('2026-11-02', 100)], { to: '2026-11-03' });
  expect(series.map((d) => d.date)).toEqual(['2026-11-02', '2026-11-03']);
  expect(series[0]).toMatchObject({ load: 100, tsb: 0 });
  expect(series[0]!.ctl).toBeCloseTo(100 / 42, 10);
  expect(series[0]!.atl).toBeCloseTo(100 / 7, 10);
  expect(series[1]!.load).toBe(0);
  expect(series[1]!.tsb).toBeCloseTo(100 / 42 - 100 / 7, 10);
});

test('a constant daily load reaches 1 − (1 − 1/τ)^n of itself after n days', () => {
  const sessions = Array.from({ length: 42 }, (_, i) =>
    at(new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), 100),
  );
  const series = dailyLoadSeries(sessions, { to: '2026-02-11' });
  expect(series).toHaveLength(42);
  // About 1 − 1/e (63 %) after one time constant, as with Banister's exponential factor.
  expect(series[41]!.ctl).toBeCloseTo(100 * (1 - (41 / 42) ** 42), 6);
  expect(series[6]!.atl).toBeCloseTo(100 * (1 - (6 / 7) ** 7), 6);
  expect(series[41]!.ctl).toBeCloseTo(63.7, 1);
});

test('sums sessions per day, fills empty days, crosses month and leap-day boundaries', () => {
  const series = dailyLoadSeries([at('2028-02-28', 40), at('2028-02-28', 60), at('2028-03-01', 50)], {
    from: '2028-02-27',
    to: '2028-03-01',
    seed: { ctl: 50, atl: 50 },
  });
  expect(series.map((d) => [d.date, d.load])).toEqual([
    ['2028-02-27', 0],
    ['2028-02-28', 100],
    ['2028-02-29', 0],
    ['2028-03-01', 50],
  ]);
  expect(series[0]!.tsb).toBe(0);
  expect(series[0]!.ctl).toBeCloseTo(50 * (1 - decayFactor(42)), 10);
});

test('no sessions and no start gives an empty series; invalid dates throw', () => {
  expect(dailyLoadSeries([], { to: '2026-11-30' })).toEqual([]);
  expect(() => dailyLoadSeries([at('2026-02-30', 1)], { to: '2026-03-01' })).toThrow(RangeError);
  expect(() => loadBreakdown([], '30.11.2026', '2026-12-01')).toThrow(RangeError);
});

/** A 1 Hz steady session with distance and heart rate. */
function steady(seconds: number, speedMps: number, bpm: number): ActivityStream {
  const time = Array.from({ length: seconds + 1 }, (_, i) => i);
  return { time, distance: time.map((t) => t * speedMps), heartRate: time.map(() => bpm) };
}

const thresholds = { hrRest: 50, lthr: 170, thresholdSpeedMps: 4, cssMps: 1 };

test('mixed endurance/strength week: plausible totals, the same effort scores the same by any method', () => {
  const week: [string, LoadSession][] = [
    // Threshold run without heart rate, scored by pace.
    [
      '2026-11-23',
      {
        sport: 'run',
        durationS: 3600,
        stream: { time: steady(3600, 4, 170).time, distance: steady(3600, 4, 170).distance! },
      },
    ],
    // The same effort with heart rate only.
    [
      '2026-11-24',
      {
        sport: 'run',
        durationS: 3600,
        stream: { time: steady(3600, 4, 170).time, heartRate: steady(3600, 4, 170).heartRate! },
      },
    ],
    ['2026-11-25', { sport: 'strength', durationS: 2700, rpe: 8 }],
    // Easy two-hour ride at IF 0.7 by heart rate.
    ['2026-11-26', { sport: 'ride', durationS: 7200, stream: steady(7200, 8, 134) }],
    // Long run at 80 % of threshold pace, without heart rate.
    [
      '2026-11-28',
      {
        sport: 'run',
        durationS: 5400,
        stream: { time: steady(5400, 3.2, 150).time, distance: steady(5400, 3.2, 150).distance! },
      },
    ],
    // 3000 m in an hour against a CSS of 1:40/100 m.
    ['2026-11-29', { sport: 'swim_pool', durationS: 3600, distanceM: 3000 }],
  ];
  const loads = week.map(([date, session]) => {
    const load = sessionLoad(session, thresholds)!;
    return { date, sport: session.sport, ...load };
  });

  expect(loads.map((l) => l.method)).toEqual(['rtss', 'hrtss', 'srpe_if', 'hrtss', 'rtss', 'stss']);
  expect(loads[0]!.load).toBeCloseTo(100, 6);
  expect(loads[1]!.load).toBeCloseTo(100, 6);
  const expected = [100, 100, 75, 2 * 100 * 0.7 ** 2, 1.5 * 100 * 0.8 ** 2, 100 * (3000 / 3600) ** 3];
  loads.forEach((l, i) => expect(l.load).toBeCloseTo(expected[i]!, 6));

  const breakdown = loadBreakdown(loads, '2026-11-23', '2026-11-29');
  const total = expected.reduce((a, b) => a + b, 0);
  // About 530: a solid but ordinary training week for an amateur, not thousands of raw TRIMP or sRPE units.
  expect(breakdown.total).toBeCloseTo(total, 6);
  expect(breakdown.total).toBeGreaterThan(450);
  expect(breakdown.total).toBeLessThan(600);
  expect(breakdown.sessions).toBe(6);
  expect(breakdown.estimated).toBe(0);
  expect(breakdown.byMethod.srpe_if).toBeCloseTo(75, 6);
  expect(breakdown.bySport.run).toBeCloseTo(296, 6);
  expect(breakdown.bySport.swim_pool).toBeCloseTo(57.87, 2);

  const series = dailyLoadSeries(loads, { to: '2026-11-29' });
  expect(series).toHaveLength(7);
  expect(series[4]).toMatchObject({ date: '2026-11-27', load: 0 });
  expect(series[6]!.atl).toBeGreaterThan(series[6]!.ctl);
  expect(series[6]!.tsb).toBeLessThan(0);
});

test('breakdown ignores sessions outside the range and sums estimates separately', () => {
  const sessions = [at('2026-11-22', 50), { ...at('2026-11-23', 30), isEstimate: true }, at('2026-11-30', 20)];
  expect(loadBreakdown(sessions, '2026-11-23', '2026-11-29')).toEqual({
    total: 30,
    estimated: 30,
    sessions: 1,
    byMethod: { hrtss: 30 },
    bySport: { run: 30 },
  });
});
