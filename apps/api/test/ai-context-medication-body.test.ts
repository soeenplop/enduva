// The medication and body blocks of an AI context (#520, src/ai/context): each from its rows, and the `ai_nutrition`
// consent gate of the medication block and the weight goal.
import type { Transaction } from '@enduva/db';
import { describe, expect, it } from 'vitest';

import { bodyContext } from '../src/ai/context/body.js';
import { medicationContext } from '../src/ai/context/medication.js';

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

const CONSENTED = [{}];
const NOT_CONSENTED: unknown[] = [];

describe('medication block', () => {
  const period = {
    substance: 'semaglutide',
    dose_amount: 0.25,
    dose_unit: 'mg',
    frequency: 'weekly',
    started_days_before: 40,
    ended_days_before: null,
    effect: 'fixed',
    effect_value: -250.4,
  };

  it('is left out without the ai_nutrition consent, reading no period', async () => {
    const tx = fakeTx(NOT_CONSENTED);
    expect(await medicationContext(tx, { day: '2026-12-09' })).toBeUndefined();
    expect(tx.statements).toBe(1);
  });

  it('is left out without a period', async () => {
    expect(await medicationContext(fakeTx(CONSENTED, []), { day: '2026-12-09' })).toBeUndefined();
  });

  it('gives substance, dose, period and the configured kcal effect of each period', async () => {
    const ended = {
      ...period,
      substance: 'other',
      dose_amount: 2.5,
      started_days_before: 200,
      ended_days_before: 50,
      effect: 'percent',
      effect_value: -10,
    };
    const none = { ...period, effect: 'none', effect_value: null };
    expect(await medicationContext(fakeTx(CONSENTED, [period, ended, none]), { day: '2026-12-09' })).toEqual({
      periods: [
        {
          substance: 'semaglutide',
          dose: 0.25,
          doseUnit: 'mg',
          frequency: 'weekly',
          startedDaysBefore: 40,
          endedDaysBefore: null,
          kcalEffect: { kind: 'fixed', kcalPerDay: -250 },
        },
        {
          substance: 'other',
          dose: 2.5,
          doseUnit: 'mg',
          frequency: 'weekly',
          startedDaysBefore: 200,
          endedDaysBefore: 50,
          kcalEffect: { kind: 'percent', percent: -10 },
        },
        {
          substance: 'semaglutide',
          dose: 0.25,
          doseUnit: 'mg',
          frequency: 'weekly',
          startedDaysBefore: 40,
          endedDaysBefore: null,
          kcalEffect: { kind: 'none' },
        },
      ],
    });
  });

  it('never selects the name of an `other` substance', async () => {
    const queries: string[] = [];
    const tx = {
      execute: async (query: { queryChunks: unknown[] }) => {
        queries.push(JSON.stringify(query.queryChunks));
        return { rows: queries.length === 1 ? CONSENTED : [] };
      },
    } as unknown as Transaction;
    await medicationContext(tx, { day: '2026-12-09' });
    expect(queries[1]).not.toContain('custom_substance');
  });
});

describe('body block', () => {
  /** One weigh-in a week, losing 0.5 kg a week, for 8 weeks up to the reference day. */
  const weighIns = Array.from({ length: 8 }, (_, i) => ({
    date: new Date(Date.parse('2026-10-21') + i * 7 * 86_400_000).toISOString().slice(0, 10),
    value: 84 - i * 0.5,
  }));

  it('is left out without a weigh-in, reading nothing else', async () => {
    const tx = fakeTx([]);
    expect(await bodyContext(tx, { day: '2026-12-09' })).toBeUndefined();
    expect(tx.statements).toBe(1);
  });

  it('gives the smoothed weight, its weekly change, body fat and, with ai_nutrition, the goal', async () => {
    const body = await bodyContext(fakeTx(weighIns, [{ value: 21.26 }], CONSENTED, [{ goal: 'lose', pace: 0.5 }]), {
      day: '2026-12-09',
    });
    expect(body).toMatchObject({
      lastWeighInDaysBefore: 0,
      weighIns: 8,
      bodyFatPercent: 21.3,
      goal: { goal: 'lose', paceKgPerWeek: 0.5 },
    });
    // The smoothed trend lags the weigh-ins: between the first (84) and the latest (80.5), losing weight.
    expect(body!.weightTrendKg).toBeGreaterThan(80.5);
    expect(body!.weightTrendKg).toBeLessThan(84);
    expect(body!.trendKgPerWeek).toBeLessThan(0);
  });

  it('leaves out the goal without ai_nutrition, and the rate with too short a history', async () => {
    const body = await bodyContext(fakeTx(weighIns.slice(-2), [], NOT_CONSENTED), { day: '2026-12-10' });
    expect(body).toEqual({
      weightTrendKg: expect.any(Number),
      lastWeighInDaysBefore: 1,
      trendKgPerWeek: null,
      weighIns: 2,
      bodyFatPercent: null,
    });
  });
});
