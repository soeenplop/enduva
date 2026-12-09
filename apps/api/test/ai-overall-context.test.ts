// The overall analysis's context blocks (#520, src/ai/context): each block from its rows, and the consent gate of the
// medication and active-energy blocks.
import type { Transaction } from '@enduva/db';
import { describe, expect, it } from 'vitest';

import { activeEnergyContext } from '../src/ai/context/active-energy.js';
import { bodyContext } from '../src/ai/context/body.js';
import { loadBalance, monotony } from '../src/ai/context/load-balance.js';
import { medicationContext } from '../src/ai/context/medication.js';
import { sportsOverview } from '../src/ai/context/sports.js';
import { strengthOverview } from '../src/ai/context/strength-overview.js';

/** A transaction that answers each statement with the next row set, and records how many it got. */
function fakeTx(...results: unknown[][]): Transaction & { statements: number } {
  const tx = {
    statements: 0,
    execute: async () => {
      tx.statements++;
      return { rows: results.shift() ?? [] };
    },
  };
  return tx as unknown as Transaction & { statements: number };
}

const at = '2026-12-09T07:00:00Z';
const day = '2026-12-09';

describe('medication block', () => {
  const period = {
    substance: 'semaglutide',
    dose_amount: 0.5,
    dose_unit: 'mg',
    frequency: 'weekly',
    started_days_ago: 40,
    ended_days_ago: null,
    effect: 'percent',
    effect_value: -10,
  };

  it('is left out without the ai_nutrition consent, reading no period', async () => {
    const tx = fakeTx([]);
    expect(await medicationContext(tx, { day })).toBeUndefined();
    expect(tx.statements).toBe(1);
  });

  it('gives the periods with their configured effect, ongoing or ended', async () => {
    const ended = {
      ...period,
      substance: 'other',
      started_days_ago: 80,
      ended_days_ago: 45,
      effect: 'none',
      effect_value: null,
    };
    const future = { ...period, ended_days_ago: -5 };
    expect(await medicationContext(fakeTx([{}], [period, ended, future]), { day })).toEqual([
      {
        substance: 'semaglutide',
        dose: 0.5,
        doseUnit: 'mg',
        frequency: 'weekly',
        startedDaysAgo: 40,
        endedDaysAgo: null,
        kcalEffect: 'percent',
        kcalEffectValue: -10,
      },
      expect.objectContaining({ substance: 'other', endedDaysAgo: 45, kcalEffect: 'none', kcalEffectValue: null }),
      // Ending after the reference day: still ongoing on it.
      expect.objectContaining({ endedDaysAgo: null }),
    ]);
  });

  it('is undefined without a period', async () => {
    expect(await medicationContext(fakeTx([{}], []), { day })).toBeUndefined();
  });
});

describe('active-energy block', () => {
  it('is left out without the ai_nutrition consent', async () => {
    const tx = fakeTx([]);
    expect(await activeEnergyContext(tx, { day })).toBeUndefined();
    expect(tx.statements).toBe(1);
  });

  it('gives the measured windows only', async () => {
    const rows = [
      { days: 7, measured: 0, avg: null },
      { days: 28, measured: 12, avg: 612.4 },
    ];
    expect(await activeEnergyContext(fakeTx([{}], rows), { day })).toEqual([
      { days: 28, daysMeasured: 12, avgKcal: 612 },
    ]);
    expect(await activeEnergyContext(fakeTx([{}], [{ days: 7, measured: 0, avg: null }]), { day })).toBeUndefined();
  });
});

describe('body block', () => {
  it('gives the weight trend, latest weight, body fat and, with ai_nutrition, the goal', async () => {
    const tx = fakeTx(
      [
        { weeks_ago: 0, kg: 81.24 },
        { weeks_ago: 2, kg: 82.06 },
      ],
      [
        { kind: 'body_fat', value: 18.04, days_ago: 3, earlier: 19.2 },
        { kind: 'weight', value: 81.1, days_ago: 1, earlier: 82.5 },
      ],
      [{}],
      [{ goal: 'lose', pace: 0.5 }],
    );
    expect(await bodyContext(tx, { at })).toEqual({
      weightWeeks: [
        { weeksAgo: 0, kg: 81.2 },
        { weeksAgo: 2, kg: 82.1 },
      ],
      latestWeight: { kg: 81.1, daysAgo: 1 },
      bodyFat: { percent: 18, daysAgo: 3, earlierPercent: 19.2 },
      goal: { type: 'lose', paceKgPerWeek: 0.5 },
    });
  });

  it('leaves out the goal without ai_nutrition, reading none', async () => {
    const tx = fakeTx([], [{ kind: 'weight', value: 81.1, days_ago: 1, earlier: null }], []);
    expect(await bodyContext(tx, { at })).toEqual({ latestWeight: { kg: 81.1, daysAgo: 1 } });
    expect(tx.statements).toBe(3);
  });

  it('is undefined without any body data or goal', async () => {
    expect(await bodyContext(fakeTx([], [], [{}], []), { at })).toBeUndefined();
  });
});

describe('sports overview', () => {
  const row = (sport: string, recent: boolean, movingS: number, easyS = 0, hardS = 0) => ({
    sport,
    recent,
    sessions: 3,
    distance_m: 30_444,
    moving_s: movingS,
    load: 150.4,
    metres_per_beat: 1.234,
    easy_s: easyS,
    moderate_s: 0,
    hard_s: hardS,
  });

  it('compares the windows per sport, by recent time, with the intensity split', async () => {
    const tx = fakeTx([row('ride', true, 3600, 1800, 1800), row('run', true, 10_800, 7200), row('run', false, 7200)]);
    const overview = await sportsOverview(tx, { before: at });
    expect(overview?.sports.map((s) => s.sport)).toEqual(['run', 'ride']);
    expect(overview?.sports[0]).toEqual({
      sport: 'run',
      recent: { sessions: 3, distanceKm: 30.4, movingHours: 3, load: 150, metresPerBeat: 1.23 },
      previous: { sessions: 3, distanceKm: 30.4, movingHours: 2, load: 150, metresPerBeat: 1.23 },
    });
    // A sport with no session in a window gets zeros there.
    expect(overview?.sports[1]?.previous).toEqual({
      sessions: 0,
      distanceKm: 0,
      movingHours: 0,
      load: 0,
      metresPerBeat: null,
    });
    expect(overview?.intensity).toEqual({ easy: 63, moderate: 0, hard: 13, unknown: 25 });
  });

  it('is undefined without sessions', async () => {
    expect(await sportsOverview(fakeTx([]), { before: at })).toBeUndefined();
  });
});

describe('strength overview', () => {
  it('gives muscle volume and 1RM trends of both windows', async () => {
    const tx = fakeTx(
      [{ recent: 6, previous: 4 }],
      [{ muscle: 'quadriceps', sets_recent: 24, sets_previous: 18, volume_recent: 12_000.4, volume_previous: 9000 }],
      [{ slug: 'barbell-back-squat', recent: 123.33, previous: null }],
    );
    expect(await strengthOverview(tx, { before: at })).toEqual({
      workoutsRecent: 6,
      workoutsPrevious: 4,
      muscles: [
        { muscle: 'quadriceps', setsRecent: 24, setsPrevious: 18, volumeKgRecent: 12_000, volumeKgPrevious: 9000 },
      ],
      exercises: [{ exercise: 'barbell-back-squat', e1rmKgRecent: 123.3, e1rmKgPrevious: null }],
    });
  });

  it('is undefined without workouts, with one statement', async () => {
    const tx = fakeTx([{ recent: 0, previous: 0 }]);
    expect(await strengthOverview(tx, { before: at })).toBeUndefined();
    expect(tx.statements).toBe(1);
  });
});

describe('load balance', () => {
  it('computes monotony and strain with rest days as 0', () => {
    expect(monotony([50, 0, 50, 0, 50, 0, 50])).toEqual({ monotony: 1.15, strain: 231, total: 200 });
    expect(monotony([40, 40, 40])).toEqual({ monotony: null, strain: null, total: 120 });
    expect(monotony([0, 0])).toEqual({ monotony: null, strain: null, total: 0 });
  });

  it('gives the ramp rate, the week and the endurance/strength split', async () => {
    const tx = fakeTx(
      [
        { days_before: 0, load: 60, ctl: 45.04 },
        { days_before: 2, load: 40, ctl: 44 },
        { days_before: 7, load: 0, ctl: 41.5 },
      ],
      [
        { days: 7, endurance: 100.4, strength: 0 },
        { days: 28, endurance: 400, strength: 120.6 },
      ],
    );
    expect(await loadBalance(tx, { day })).toEqual({
      rampRate: 3.5,
      monotony: 0.62,
      strain: 62,
      weekLoad: 100,
      split: [
        { days: 7, endurance: 100, strength: 0 },
        { days: 28, endurance: 400, strength: 121 },
      ],
    });
  });

  it('is undefined without any load', async () => {
    const tx = fakeTx([], [{ days: 7, endurance: 0, strength: 0 }]);
    expect(await loadBalance(tx, { day })).toBeUndefined();
  });
});
