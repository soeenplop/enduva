// The AI context builders (#518, src/ai/context): each block from its rows, the nutrition block's consent gate, and
// the size budget.
import { Readable } from 'node:stream';

import { STREAM_FORMAT } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import type { ActivityStream } from '@enduva/domain';
import { describe, expect, it, vi } from 'vitest';

import { serializeStream } from '../src/activities/streams.js';

import { ContextTooLarge, fitToBudget } from '../src/ai/context/budget.js';
import { comparableSessions, HISTORY_WEEKS, personalRecords, weeklyHistory } from '../src/ai/context/history.js';
import { nutritionContext } from '../src/ai/context/nutrition.js';
import {
  drift,
  SESSION_MAX_ENTRIES,
  sessionContext,
  type StoredLap,
  type StoredSession,
  streamFacts,
  swimSets,
} from '../src/ai/context/session.js';
import { recentStrength } from '../src/ai/context/strength.js';
import { trainingLoadContext } from '../src/ai/context/training-load.js';
import type { Storage } from '../src/storage/storage.js';

const targets = vi.hoisted(() => ({ weightKg: 70 as number | null, medicationKcal: 0 }));
vi.mock('../src/nutrition/targets.js', () => ({
  nutritionTargetsOn: async (_tx: unknown, date: string) => ({
    date,
    missing: [],
    weightKg: targets.weightKg,
    bodyFatPercent: null,
    target: { totalKcal: 2400, proteinG: 140, carbsG: 300, medicationKcal: targets.medicationKcal },
  }),
}));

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

const stored = (overrides: Partial<StoredSession> = {}): StoredSession => ({
  sport: 'run',
  sub_type: 'road',
  duration_s: 1717.4,
  moving_time_s: 1700,
  distance_m: 5330.2,
  elevation_gain_m: 12.4,
  avg_heart_rate: 151.3,
  max_heart_rate: 172,
  avg_speed_mps: 3.1357,
  avg_cadence: 170,
  energy_kcal: 402,
  rpe: null,
  load_value: 41.27,
  load_method: 'hrtss',
  laps: [],
  splits: null,
  best_efforts: null,
  ...overrides,
});

const lap = (kind: string, startOffsetS: number, durationS: number, distanceM: number | null): StoredLap => ({
  kind,
  startOffsetS,
  durationS,
  distanceM,
  avgHeartRate: 150,
  avgSpeedMps: distanceM === null ? null : distanceM / durationS,
});

describe('session block', () => {
  it('keeps device laps and kilometre splits apart, so they are never one list (5.33 km run, #518)', () => {
    const laps = [
      lap('device_lap', 0, 860, 2665),
      lap('device_lap', 860, 857, 2665),
      ...Array.from({ length: 5 }, (_, i) => lap('auto_km', i * 320, 320, 1000)),
    ];
    const session = sessionContext(stored({ laps }));
    expect(session.deviceLaps).toHaveLength(2);
    expect(session.kmSplits).toHaveLength(5);
    expect(session.deviceLaps!.reduce((sum, l) => sum + l.distanceM!, 0)).toBe(5330);
    expect(session.kmSplits!.reduce((sum, l) => sum + l.distanceM!, 0)).toBe(5000);
    expect(session).not.toHaveProperty('laps');
    expect(session).not.toHaveProperty('swimSets');
  });

  it('falls back to the stream’s kilometre splits without auto_km laps', () => {
    const session = sessionContext(stored({ splits: [{ movingS: 320, distanceM: 1000, avgHeartRate: 148.6 }] }));
    expect(session.kmSplits).toEqual([{ durationS: 320, distanceM: 1000, avgHeartRate: 149, pace: '5:20 min/km' }]);
  });

  it('rounds the numbers and keeps the load with its method', () => {
    const session = sessionContext(stored());
    expect(session).toMatchObject({
      durationS: 1717,
      distanceM: 5330,
      pace: '5:19 min/km',
      load: { value: 41.3, method: 'hrtss' },
    });
  });

  it.each(['anna_birthday_run', 'with_my_coach'])('leaves out the unknown sub-type %s', (subType) => {
    expect(sessionContext(stored({ sub_type: subType })).subType).toBeNull();
  });

  it('caps each list at SESSION_MAX_ENTRIES', () => {
    const laps = Array.from({ length: 50 }, (_, i) => lap('device_lap', i * 60, 60, 200));
    expect(sessionContext(stored({ laps })).deviceLaps).toHaveLength(SESSION_MAX_ENTRIES);
  });

  it('sends only the sport’s standard best efforts', () => {
    const session = sessionContext(
      stored({
        best_efforts: [
          { distanceM: 1000, elapsedS: 301.6 },
          { distanceM: 5000, elapsedS: 1590 },
          { distanceM: 400, elapsedS: 80 },
        ],
      }),
    );
    expect(session.bestEfforts).toEqual([
      { distanceM: 1000, seconds: 302 },
      { distanceM: 5000, seconds: 1590 },
    ]);
  });

  it('adds stream facts when given', () => {
    const heartRateZones = {
      basis: 'max_hr',
      isEstimate: false,
      boundsBpm: [114, 133, 152, 171],
      percent: [5, 10, 40, 40, 5],
    };
    expect(sessionContext(stored(), { heartRateZones }).heartRateZones).toEqual(heartRateZones);
  });
});

describe('swim sets', () => {
  it('groups pool lengths into sets at pauses and gives the pace per 100 m (1000 m pool swim, #518)', () => {
    const lengths: StoredLap[] = [];
    let t = 0;
    for (let set = 0; set < 4; set++) {
      for (let i = 0; i < 10; i++) {
        lengths.push({ ...lap('pool_length', t, 30 + set, 25), avgHeartRate: null, avgSpeedMps: null });
        t += 30 + set;
      }
      t += 45; // rest
    }
    const sets = swimSets(lengths);
    expect(sets).toHaveLength(4);
    expect(sets[0]).toEqual({
      lengths: 10,
      distanceM: 250,
      durationS: 300,
      pace: '2:00 min/100 m',
      avgHeartRate: null,
      restAfterS: 45,
    });
    expect(sets[3]).toMatchObject({ pace: '2:12 min/100 m', restAfterS: null });
    const session = sessionContext(stored({ sport: 'swim_pool', sub_type: 'lap_swimming', laps: lengths }));
    expect(session.swimSets).toHaveLength(4);
    expect(session).not.toHaveProperty('kmSplits');
  });

  it('paces a set by its lengths with a distance only', () => {
    const sets = swimSets([lap('pool_length', 0, 30, 25), { ...lap('pool_length', 30, 30, 25), distanceM: null }]);
    expect(sets).toEqual([
      { lengths: 2, distanceM: null, durationS: 60, pace: '2:00 min/100 m', avgHeartRate: 150, restAfterS: null },
    ]);
  });

  it('keeps short gaps (a turn) inside a set', () => {
    const sets = swimSets([lap('pool_length', 0, 30, 25), lap('pool_length', 33, 30, 25)]);
    expect(sets).toHaveLength(1);
  });
});

describe('drift', () => {
  const stream = (hr: (t: number) => number, speed: (t: number) => number, seconds = 1800): ActivityStream => {
    const time = Array.from({ length: seconds + 1 }, (_, i) => i);
    return { time, heartRate: time.map(hr), speed: time.map(speed) };
  };

  it('compares the halves and gives the decoupling', () => {
    const result = drift(
      stream(
        (t) => (t < 900 ? 140 : 154),
        () => 3,
      ),
    );
    expect(result).toEqual({
      firstHalf: { avgHeartRate: 140, avgSpeedMps: 3 },
      secondHalf: { avgHeartRate: 154, avgSpeedMps: 3 },
      decouplingPercent: 9.1,
    });
  });

  it('leaves standing still out of the speed', () => {
    const result = drift(
      stream(
        () => 140,
        (t) => (t % 2 === 0 ? 0 : 3),
      ),
    );
    expect(result?.firstHalf.avgSpeedMps).toBe(3);
  });

  it('needs at least 10 minutes', () => {
    expect(
      drift(
        stream(
          () => 140,
          () => 3,
          300,
        ),
      ),
    ).toBeUndefined();
  });
});

describe('streamFacts', () => {
  it('uses custom heart-rate zone boundaries from thresholds when configured', async () => {
    const payload = serializeStream({
      format: STREAM_FORMAT,
      time: [0, 10, 20, 30],
      heartRate: [115, 130, 155, 175],
    });
    const storage = {
      open: async () => Readable.toWeb(Readable.from([payload])),
    } as unknown as Storage;
    const tx = fakeTx(
      [{ id: 'a1', user_id: 'u1', revision: 'r1' }],
      [
        {
          source: 'user',
          validFrom: '2026-01-01',
          hrMax: 190,
          hrRest: 50,
          lthr: null,
          thresholdSpeedMps: null,
          cssMps: null,
          hrZoneBoundaries: [120, 140, 160, 180],
        },
      ],
      [{ birth_date: null }],
    );
    const facts = await streamFacts(tx, storage, { id: 'a1', localDate: '2026-12-09', maxHeartRate: 175 });
    expect(facts.heartRateZones).toEqual({
      basis: 'custom',
      isEstimate: false,
      boundsBpm: [120, 140, 160, 180],
      percent: [33, 33, 33, 0, 0],
    });
  });
});

describe('history blocks', () => {
  const before = '2026-12-09T07:00:00.000Z';

  it('fills the weeks without sessions and is undefined without any', async () => {
    const weeks = await weeklyHistory(
      fakeTx([{ weeks_ago: 1, sessions: 3, distance_m: 24_512, moving_s: 9000, load: 160.4, metres_per_beat: 1.234 }]),
      { before, sport: 'run' },
    );
    expect(weeks).toHaveLength(HISTORY_WEEKS);
    expect(weeks![0]).toEqual({
      weeksAgo: 0,
      sessions: 0,
      distanceKm: 0,
      movingHours: 0,
      load: 0,
      metresPerBeat: null,
    });
    expect(weeks![1]).toEqual({
      weeksAgo: 1,
      sessions: 3,
      distanceKm: 24.5,
      movingHours: 2.5,
      load: 160,
      metresPerBeat: 1.23,
    });
    expect(await weeklyHistory(fakeTx([]), { before })).toBeUndefined();
  });

  it('maps comparable sessions and skips the query without a distance', async () => {
    const rows = [
      {
        days_ago: 3,
        distance_m: 5100.4,
        moving_time_s: 1650,
        avg_speed_mps: 3.091,
        avg_heart_rate: 149.6,
        elevation_gain_m: 20,
        load: 40.04,
      },
    ];
    expect(await comparableSessions(fakeTx(rows), { before, sport: 'run', distanceM: 5330 })).toEqual([
      {
        daysAgo: 3,
        distanceM: 5100,
        movingTimeS: 1650,
        pace: '5:24 min/km',
        avgHeartRate: 150,
        elevationGainM: 20,
        load: 40,
      },
    ]);
    const tx = fakeTx();
    expect(await comparableSessions(tx, { before, sport: 'run', distanceM: 0 })).toBeUndefined();
    expect(tx.statements).toBe(0);
  });

  it('gives records only for sports with standard distances', async () => {
    expect(
      await personalRecords(fakeTx([{ distance_m: 5000, seconds: 1499.6, days_ago: 40 }]), { before, sport: 'run' }),
    ).toEqual([{ distanceM: 5000, seconds: 1500, daysAgo: 40 }]);
    const tx = fakeTx();
    expect(await personalRecords(tx, { before, sport: 'hike' })).toBeUndefined();
    expect(tx.statements).toBe(0);
  });
});

describe('training load block', () => {
  it('distinguishes starting form from the following day and skips stale history', async () => {
    const context = (days_before: number) =>
      trainingLoadContext(
        fakeTx([{ days_before, ctl: 45, atl: 70, tsb: 1 }], [], [], [], [{ load_model: 'trimp', sex: null }]),
        { day: '2026-10-14', at: '2026-10-14T12:00:00Z' },
      );
    expect(await context(0)).toMatchObject({ startingForm: 'balanced', nextDayForm: 'fatigued' });
    expect(await context(7)).toBeUndefined();
  });
  it('gives the load trend, VO2max and thresholds', async () => {
    const tx = fakeTx(
      [
        { days_before: 0, ctl: 42.34, atl: 55.55, tsb: -13.21 },
        { days_before: 7, ctl: 40, atl: 38, tsb: 2 },
      ],
      [{ current: 51.26, earlier: 49.9 }],
      [
        {
          source: 'user',
          validFrom: '2026-01-01',
          hrMax: 190,
          hrRest: 48,
          lthr: null,
          thresholdSpeedMps: 4,
          cssMps: 1.25,
        },
      ],
      [{ birth_date: null }],
      [{ load_model: 'tss', sex: null }],
    );
    expect(await trainingLoadContext(tx, { day: '2026-12-09', at: '2026-12-09T07:00:00Z' })).toEqual({
      scale: 'TSS',
      startingForm: 'fatigued',
      nextDayForm: 'fatigued',
      load: [
        { daysBefore: 0, ctl: 42.3, atl: 55.6, tsb: -13.2 },
        { daysBefore: 7, ctl: 40, atl: 38, tsb: 2 },
      ],
      vo2max: { current: 51.3, earlier: 49.9 },
      thresholds: {
        hrMax: 190,
        hrRest: 48,
        lthr: 169,
        thresholdPace: '4:10 min/km',
        css: '1:20 min/100 m',
        estimated: ['lthr'],
      },
    });
  });

  it('is undefined for a new user', async () => {
    expect(
      await trainingLoadContext(fakeTx([], [{ current: null, earlier: null }], [], [{ birth_date: null }]), {
        day: '2026-12-09',
        at: '2026-12-09T07:00:00Z',
      }),
    ).toBeUndefined();
  });
});

describe('strength block', () => {
  it('aggregates workouts with their muscle groups, top 5', async () => {
    const tx = fakeTx(
      [{ id: 'w1', hours_before: 20.4, duration_min: 62.3, rpe: 8, load: 55.55 }],
      [{ workout_id: 'w1', sets: 18, volume: 9120.5 }],
      ['quadriceps', 'glutes', 'hamstrings', 'calves', 'abdominals', 'lower_back'].map((muscle, i) => ({
        workout_id: 'w1',
        muscle,
        sets: 8 - i,
      })),
    );
    expect(await recentStrength(tx, { before: '2026-12-09T07:00:00Z' })).toEqual([
      {
        hoursBefore: 20,
        durationMin: 62,
        workingSets: 18,
        volumeKg: 9121,
        muscles: { quadriceps: 8, glutes: 7, hamstrings: 6, calves: 5, abdominals: 4 },
        rpe: 8,
        load: 55.6,
      },
    ]);
  });

  it('is undefined without workouts, with one statement', async () => {
    const tx = fakeTx([]);
    expect(await recentStrength(tx, { before: '2026-12-09T07:00:00Z' })).toBeUndefined();
    expect(tx.statements).toBe(1);
  });
});

describe('nutrition block', () => {
  const day = { date: '2026-12-08', days_before: 1, meals: 2, entries: 5, kcal: 2101.4, protein: 98.6, carbs: 250.2 };

  it('is left out without the ai_nutrition consent, reading no diary', async () => {
    const tx = fakeTx([]);
    expect(await nutritionContext(tx, { day: '2026-12-09' })).toBeUndefined();
    expect(tx.statements).toBe(1);
  });

  it('gives daily aggregates against the target, with protein per kg', async () => {
    targets.weightKg = 70;
    targets.medicationKcal = 0;
    expect(await nutritionContext(fakeTx([{}], [day]), { day: '2026-12-09' })).toEqual({
      days: [
        {
          daysBefore: 1,
          mealsLogged: 2,
          entries: 5,
          kcal: 2101,
          targetKcal: 2400,
          proteinG: 99,
          targetProteinG: 140,
          proteinGPerKg: 1.4,
          carbsG: 250,
          targetCarbsG: 300,
        },
      ],
    });
  });

  it('says only that the target was adjusted for a medication', async () => {
    targets.medicationKcal = -300;
    const context = await nutritionContext(fakeTx([{}], [day]), { day: '2026-12-09' });
    expect(context?.kcalTargetAdjustedForMedication).toBe(true);
    expect(JSON.stringify(context)).not.toMatch(/semaglutide|tirzepatide|substance|dose/);
    targets.medicationKcal = 0;
  });
});

describe('budget', () => {
  it('drops blocks in the given order until the context fits', () => {
    const context = { a: 'x'.repeat(50), b: 'y'.repeat(50), c: 'z'.repeat(50) };
    expect(fitToBudget(context, ['c', 'b'], 1000)).toEqual({ context, dropped: [] });
    const fitted = fitToBudget(context, ['c', 'b'], 120);
    expect(fitted.dropped).toEqual(['c']);
    expect(Object.keys(fitted.context)).toEqual(['a', 'b']);
    expect(fitToBudget(context, ['c', 'b'], 70).dropped).toEqual(['c', 'b']);
  });

  it('skips absent blocks and throws when the required ones alone are too large', () => {
    expect(fitToBudget({ a: 'x'.repeat(50), b: undefined }, ['b'], 70).dropped).toEqual([]);
    expect(() => fitToBudget({ a: 'x'.repeat(100) }, [], 50)).toThrow(ContextTooLarge);
  });
});
