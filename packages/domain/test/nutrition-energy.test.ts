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
  const goal: NutritionGoal = {
    goal: 'lose',
    paceKgPerWeek: 0.5,
    activitySource: 'estimate',
    activityLevel: 'moderate',
  };
  const measure: NutritionGoal = {
    ...goal,
    activitySource: 'measure',
    activeEnergyShare: 0.5,
    activeEnergyWindowDays: 3,
  };

  test('breakdown: formula, activity factor, goal delta, floor and the target before medication', () => {
    expect(dailyTarget(man, goal)).toMatchObject({
      bmrFormula: 'mifflin_st_jeor',
      bmrKcal: 1780,
      basisKcal: 1780,
      activityFactor: 1.55,
      goalKcal: -550,
      floorKcal: 1780,
      unadjustedKcal: 1780 * 1.55 - 550,
      medicationKcal: 0,
    });
    expect(dailyTarget({ ...man, bodyFatFraction: 0.15 }, goal).bmrFormula).toBe('katch_mcardle');
    // Measured with data: the credited energy is added to the resting basis, no factor.
    expect(dailyTarget(man, measure, [600, 600, 600], undefined, 2100)).toMatchObject({
      basisKcal: 2100,
      activityFactor: null,
      tdeeKcal: 2400,
    });
    // Measured without data: the basis × 1.2.
    expect(dailyTarget(man, measure, [], undefined, 2100)).toMatchObject({ basisKcal: 2100, activityFactor: 1.2 });
  });

  test('sanity check (#654): 83 kg, 182 cm, 35 years, male, −0.5 kg/week', () => {
    const owner: BodyInput = { sex: 'male', weightKg: 83, heightCm: 182, ageYears: 35 };
    // BMR = 10·83 + 6.25·182 − 5·35 + 5 = 1797.5; the goal takes 0.5 · 7700 / 7 = 550 kcal a day.
    const sedentary = dailyTarget(owner, { ...goal, activityLevel: 'sedentary' });
    expect(sedentary).toMatchObject({ bmrKcal: 1797.5, goalKcal: -550, floorKcal: 1797.5 });
    // 1797.5 · 1.2 − 550 = 1607 is below BMR, so the floor raises the target to BMR.
    expect(sedentary.tdeeKcal).toBeCloseTo(2157);
    expect(sedentary.totalKcal).toBe(1797.5);
    expect(dailyTarget(owner, { ...goal, activityLevel: 'light' }).totalKcal).toBeCloseTo(1921.6, 1);
    expect(dailyTarget(owner, goal).totalKcal).toBeCloseTo(2236.1, 1);
  });

  test('estimate: classic factor, measured energy ignored', () => {
    const target = dailyTarget(man, goal, [600, 600, 600]);
    expect(target.bmrKcal).toBe(1780);
    expect(target.tdeeKcal).toBeCloseTo(2759);
    expect(target.activeEnergy).toBeUndefined();
    expect(target.totalKcal).toBeCloseTo(2209);
  });

  test('resting energy replaces only the measured basis, retaining share, goal and medication', () => {
    const result = dailyTarget(man, measure, [1000, 1000, 1000], { kind: 'fixed', kcalPerDay: -100 }, 2100);
    expect(result).toMatchObject({ bmrKcal: 1780, tdeeKcal: 2600, totalKcal: 1950, medicationKcal: -100 });
    expect(dailyTarget(man, measure, [], undefined, 2100).tdeeKcal).toBe(2520);
    expect(dailyTarget(man, goal, [], undefined, 2100)).toEqual(dailyTarget(man, goal));
  });

  test('measure: BMR plus the credited share of the window average, activity level ignored', () => {
    const target = dailyTarget(man, { ...measure, activityLevel: 'very_active' }, [300, 600, 900]);
    expect(target.activeEnergy).toEqual({ windowDays: 3, daysWithData: 3, averageKcal: 600, creditedKcal: 300 });
    expect(target.tdeeKcal).toBe(2080);
    // −550 for 0.5 kg/week would go below BMR, so the floor holds.
    expect(target.totalKcal).toBe(1780);
    expect(dailyTarget(man, { ...measure, goal: 'gain' }, [300, 600, 900]).totalKcal).toBe(2080 + 550);
  });

  test('measure: the share defaults to 70 % and the window to 7 days', () => {
    const target = dailyTarget(
      man,
      { ...goal, goal: 'maintain', activitySource: 'measure' },
      [700, 700, 700, 700, 700, 700, 700],
    );
    expect(target.activeEnergy).toMatchObject({ windowDays: 7, averageKcal: 700 });
    expect(target.totalKcal).toBeCloseTo(1780 + 490);
  });

  test('measure: n = 1 is today only, and days past the window are ignored', () => {
    const target = dailyTarget(man, { ...measure, activeEnergyWindowDays: 1 }, [200, 2000]);
    expect(target.activeEnergy).toEqual({ windowDays: 1, daysWithData: 1, averageKcal: 200, creditedKcal: 100 });
  });

  test('measure: days without data count as 0 but stay in the average', () => {
    const target = dailyTarget(man, measure, [null, 900]);
    expect(target.activeEnergy).toEqual({ windowDays: 3, daysWithData: 1, averageKcal: 300, creditedKcal: 150 });
    expect(dailyTarget(man, measure, [Number.NaN, -50, 900]).activeEnergy?.averageKcal).toBe(300);
  });

  test('measure: without any data the TDEE falls back to BMR × 1.2', () => {
    const target = dailyTarget(man, { ...measure, goal: 'maintain' }, [null, null, null]);
    expect(target.activeEnergy).toEqual({ windowDays: 3, daysWithData: 0, averageKcal: null, creditedKcal: 0 });
    expect(target.tdeeKcal).toBeCloseTo(2136);
    expect(dailyTarget(man, { ...measure, goal: 'maintain' }).totalKcal).toBeCloseTo(2136);
  });

  test('measure: share 0 gives BMR, and the window is clamped to 1–7 days', () => {
    expect(dailyTarget(man, { ...measure, goal: 'maintain', activeEnergyShare: 0 }, [800]).totalKcal).toBe(1780);
    expect(dailyTarget(man, { ...measure, activeEnergyWindowDays: 30 }).activeEnergy?.windowDays).toBe(7);
    expect(dailyTarget(man, { ...measure, activeEnergyWindowDays: 0 }).activeEnergy?.windowDays).toBe(1);
  });

  test('measure: the floor still holds on a quiet day', () => {
    const target = dailyTarget(woman, { ...measure, paceKgPerWeek: 1 }, [50, 50, 50]);
    expect(target.totalKcal).toBeCloseTo(1320.25);
  });

  test('an aggressive deficit is floored at BMR', () => {
    const target = dailyTarget(woman, { ...goal, paceKgPerWeek: 1, activityLevel: 'sedentary' });
    expect(target.totalKcal).toBeCloseTo(1320.25);
  });

  test('macros follow the total, so measured energy adds fat and carbs', () => {
    const quiet = dailyTarget(man, { ...measure, goal: 'maintain' }, [100, 100, 100]);
    const busy = dailyTarget(man, { ...measure, goal: 'maintain' }, [900, 900, 900]);
    expect(busy.proteinG).toBe(quiet.proteinG);
    expect(busy.carbsG).toBeGreaterThan(quiet.carbsG);
    expect(busy.fatG).toBeGreaterThan(quiet.fatG);
  });
});
