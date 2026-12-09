import { describe, expect, test } from 'vitest';

import {
  activeMedicationPeriod,
  dailyTarget,
  type BodyInput,
  type MedicationEffect,
  type NutritionGoal,
} from '../src/index.js';

// Medication periods and their effect on the kcal target (#488).

const man: BodyInput = { sex: 'male', weightKg: 80, heightCm: 180, ageYears: 30 };
// BMR 1780, TDEE 1780 × 1.55 = 2759, −550 for 0.5 kg/week: base 2209, floor 1780.
const goal: NutritionGoal = {
  goal: 'lose',
  paceKgPerWeek: 0.5,
  activitySource: 'estimate',
  activityLevel: 'moderate',
};

describe('dailyTarget with a medication effect', () => {
  test('none leaves the target as it is', () => {
    const target = dailyTarget(man, goal, [], { kind: 'none' });
    expect(target.totalKcal).toBeCloseTo(2209);
    expect(target.medicationKcal).toBe(0);
  });

  test('fixed adds the kcal per day to the base', () => {
    const lower = dailyTarget(man, goal, [], { kind: 'fixed', kcalPerDay: -300 });
    expect(lower.totalKcal).toBeCloseTo(1909);
    expect(lower.medicationKcal).toBeCloseTo(-300);
    expect(dailyTarget(man, goal, [], { kind: 'fixed', kcalPerDay: 200 }).totalKcal).toBeCloseTo(2409);
  });

  test('percent scales the computed base target', () => {
    const target = dailyTarget(man, goal, [], { kind: 'percent', percent: -10 });
    expect(target.totalKcal).toBeCloseTo(2209 * 0.9);
    expect(target.medicationKcal).toBeCloseTo(-220.9);
  });

  test('the floor still holds and the reported adjustment is what was applied', () => {
    const target = dailyTarget(man, goal, [], { kind: 'fixed', kcalPerDay: -1000 });
    expect(target.totalKcal).toBe(1780);
    expect(target.medicationKcal).toBeCloseTo(1780 - 2209);
    const percent = dailyTarget(man, goal, [], { kind: 'percent', percent: -50 });
    expect(percent.totalKcal).toBe(1780);
  });

  test('applies to a measured target as well', () => {
    // Maintain, measured: 1780 + 1000 × 0.7 = 2480; −10 % is −248.
    const measured: NutritionGoal = { ...goal, goal: 'maintain', activitySource: 'measure', activeEnergyWindowDays: 1 };
    const target = dailyTarget(man, measured, [1000], { kind: 'percent', percent: -10 });
    expect(target.medicationKcal).toBeCloseTo(-248);
    expect(target.totalKcal).toBeCloseTo(2480 * 0.9);
  });

  test('macros follow the adjusted total', () => {
    const plain = dailyTarget(man, goal);
    const lower = dailyTarget(man, goal, [], { kind: 'fixed', kcalPerDay: -300 });
    expect(lower.proteinG).toBe(plain.proteinG);
    expect(lower.carbsG).toBeLessThan(plain.carbsG);
  });
});

describe('activeMedicationPeriod', () => {
  type Period = { id: string; startDate: string; endDate: string | null; effect: MedicationEffect };
  const first: Period = {
    id: 'a',
    startDate: '2026-11-01',
    endDate: null,
    effect: { kind: 'fixed', kcalPerDay: -100 },
  };
  const escalation: Period = {
    id: 'b',
    startDate: '2026-11-29',
    endDate: null,
    effect: { kind: 'fixed', kcalPerDay: -250 },
  };

  test('finds the period covering the day, start and end inclusive', () => {
    const ended = { ...first, endDate: '2026-11-28' };
    expect(activeMedicationPeriod([ended], '2026-10-31')).toBeUndefined();
    expect(activeMedicationPeriod([ended], '2026-11-01')).toBe(ended);
    expect(activeMedicationPeriod([ended], '2026-11-28')).toBe(ended);
    expect(activeMedicationPeriod([ended], '2026-11-29')).toBeUndefined();
  });

  test('on the same start day the first period passed wins (the API passes the most recently changed first)', () => {
    const newer = { ...escalation, id: 'newer', startDate: first.startDate };
    expect(activeMedicationPeriod([newer, first], '2026-11-10')?.id).toBe('newer');
    expect(activeMedicationPeriod([first, newer], '2026-11-10')?.id).toBe('a');
  });

  test('a dose change on day X applies from day X, even while the old period is still open', () => {
    const periods = [escalation, first];
    expect(activeMedicationPeriod(periods, '2026-11-28')?.id).toBe('a');
    expect(activeMedicationPeriod(periods, '2026-11-29')?.id).toBe('b');
    const target = (day: string) =>
      dailyTarget(man, goal, [], activeMedicationPeriod(periods, day)?.effect ?? { kind: 'none' }).totalKcal;
    expect(target('2026-11-28')).toBeCloseTo(2109);
    expect(target('2026-11-29')).toBeCloseTo(1959);
    expect(target('2026-10-31')).toBeCloseTo(2209);
  });
});
