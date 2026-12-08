import { describe, expect, test } from 'vitest';

import {
  basalMetabolicRate,
  dailyTarget,
  goalKcalDelta,
  kcalFloor,
  macroTargets,
  totalDailyEnergyExpenditure,
  type BodyInput,
  type NutritionGoal,
} from '../src/index.js';

const man: BodyInput = { sex: 'male', weightKg: 80, heightCm: 180, ageYears: 30 };
const woman: BodyInput = { sex: 'female', weightKg: 60, heightCm: 165, ageYears: 30 };

describe('basalMetabolicRate', () => {
  test('uses Mifflin–St Jeor by sex', () => {
    expect(basalMetabolicRate(man)).toBe(1780);
    expect(basalMetabolicRate(woman)).toBeCloseTo(1320.25);
  });

  test('uses the midpoint constant when sex is unknown', () => {
    expect(basalMetabolicRate({ ...man, sex: null })).toBe(1697);
  });

  test('switches to Katch–McArdle when body fat is known', () => {
    expect(basalMetabolicRate({ ...man, bodyFatFraction: 0.15 })).toBeCloseTo(1838.8);
  });

  test('ignores an implausible body fat (e.g. 15 entered as a fraction)', () => {
    expect(basalMetabolicRate({ ...man, bodyFatFraction: 15 })).toBe(1780);
  });
});

test('TDEE is BMR × activity factor', () => {
  expect(totalDailyEnergyExpenditure(1780, 1.55)).toBeCloseTo(2759);
});

describe('goalKcalDelta', () => {
  test('turns kg/week into a daily delta at 7700 kcal/kg', () => {
    expect(goalKcalDelta('lose', 0.5)).toBeCloseTo(-550);
    expect(goalKcalDelta('gain', 0.25)).toBeCloseTo(275);
    expect(goalKcalDelta('maintain', 0.5)).toBe(0);
  });

  test('clamps the pace to 1 kg/week and ignores negatives', () => {
    expect(goalKcalDelta('lose', 3)).toBeCloseTo(-1100);
    expect(goalKcalDelta('gain', -1)).toBe(0);
  });
});

test('the floor is the higher of BMR and the absolute minimum', () => {
  expect(kcalFloor(1780, 'male')).toBe(1780);
  expect(kcalFloor(1100, 'female')).toBe(1200);
  expect(kcalFloor(1400, 'male')).toBe(1500);
});

describe('macroTargets', () => {
  test('protein per kg, fat share, carbs as the remainder', () => {
    const macros = macroTargets(2000, 70);
    expect(macros.proteinG).toBeCloseTo(126);
    expect(macros.fatG).toBeCloseTo(600 / 9);
    expect(macros.carbsG).toBeCloseTo(224);
  });

  test('cuts carbs, then fat, before protein', () => {
    const macros = macroTargets(1000, 100, { proteinGPerKg: 2, fatShare: 0.3 });
    expect(macros).toEqual({ proteinG: 200, fatG: 200 / 9, carbsG: 0, proteinCapped: false });
    expect(macroTargets(800, 100, { proteinGPerKg: 2, fatShare: 0.3 })).toEqual({
      proteinG: 200,
      fatG: 0,
      carbsG: 0,
      proteinCapped: false,
    });
  });

  test('caps protein at the kcal target and flags it (#462)', () => {
    const macros = macroTargets(500, 100, { proteinGPerKg: 2, fatShare: 0.3 });
    expect(macros).toEqual({ proteinG: 125, fatG: 0, carbsG: 0, proteinCapped: true });
    const kcal = macros.proteinG * 4 + macros.fatG * 9 + macros.carbsG * 4;
    expect(kcal).toBeLessThanOrEqual(500);
  });
});

describe('dailyTarget', () => {
  const goal: NutritionGoal = { goal: 'lose', paceKgPerWeek: 0.5, activityLevel: 'moderate', dynamicMode: 'off' };

  test('static mode: classic factor, training energy ignored', () => {
    const target = dailyTarget(man, goal, [600]);
    expect(target.bmrKcal).toBe(1780);
    expect(target.baseKcal).toBeCloseTo(2209);
    expect(target.trainingKcalAdded).toBe(0);
    expect(target.totalKcal).toBeCloseTo(2209);
  });

  test('full mode: non-exercise factor plus all training energy', () => {
    const target = dailyTarget(man, { ...goal, dynamicMode: 'full' }, [450, 150]);
    expect(target.baseKcal).toBeCloseTo(1780 * 1.4 - 550);
    expect(target.trainingKcalAdded).toBe(600);
    expect(target.totalKcal).toBeCloseTo(2542);
  });

  test('partial mode scales training energy, defaulting to half', () => {
    expect(dailyTarget(man, { ...goal, dynamicMode: 'partial' }, [600]).trainingKcalAdded).toBe(300);
    const scaled = dailyTarget(man, { ...goal, dynamicMode: 'partial', trainingEnergyFactor: 0.25 }, [600]);
    expect(scaled.trainingKcalAdded).toBe(150);
  });

  test('a rest day in dynamic mode is below the static target', () => {
    const rest = dailyTarget(man, { ...goal, dynamicMode: 'full' });
    expect(rest.totalKcal).toBeLessThan(dailyTarget(man, goal).totalKcal);
  });

  test('ignores negative and non-finite training energy', () => {
    const target = dailyTarget(man, { ...goal, dynamicMode: 'full' }, [300, -50, Number.NaN]);
    expect(target.trainingKcalAdded).toBe(300);
  });

  test('an aggressive deficit is floored at BMR', () => {
    const target = dailyTarget(woman, { ...goal, paceKgPerWeek: 1, activityLevel: 'sedentary' });
    expect(target.baseKcal).toBeCloseTo(1320.25);
  });

  test('macros follow the total, so training energy adds fat and carbs', () => {
    const rest = dailyTarget(man, { ...goal, dynamicMode: 'full' });
    const training = dailyTarget(man, { ...goal, dynamicMode: 'full' }, [600]);
    expect(training.proteinG).toBe(rest.proteinG);
    expect(training.carbsG).toBeGreaterThan(rest.carbsG);
    expect(training.fatG).toBeGreaterThan(rest.fatG);
  });
});
