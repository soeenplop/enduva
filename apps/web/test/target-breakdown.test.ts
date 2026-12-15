import type { DailyNutritionTarget } from '@enduva/api-client';
import { describe, expect, it } from 'vitest';
import { breakdownRows } from '../src/nutrition/Targets';

// The daily kcal target's breakdown (#654) in the default locale (en), from the API's numbers.
const target: DailyNutritionTarget = {
  totalKcal: 1822,
  medicationKcal: 0,
  bmrKcal: 1822,
  tdeeKcal: 2187,
  proteinG: 147,
  fatG: 60,
  carbsG: 173,
  proteinCapped: false,
  breakdown: {
    bmr: { formula: 'mifflin_st_jeor', sex: 'male', weightKg: 83, heightCm: 182, ageYears: 35, bodyFatPercent: null },
    activity: { source: 'estimate', level: 'sedentary', basis: 'bmr', basisKcal: 1822, factor: 1.2, addedKcal: 365 },
    goal: { goal: 'lose', paceKgPerWeek: 0.5, kcal: -550 },
    floor: { kcal: 1822, addedKcal: 185 },
  },
};

const summary = (rows: ReturnType<typeof breakdownRows>) => rows.map(({ key, kcal }) => [key, kcal]);

describe('breakdownRows', () => {
  it('lists BMR, activity, expenditure, goal, the floor that raised the target and the target', () => {
    const rows = breakdownRows(target);
    expect(summary(rows)).toEqual([
      ['bmr', 1822],
      ['activity', 365],
      ['tdee', 2187],
      ['goal', -550],
      ['floor', 185],
      ['total', 1822],
    ]);
    expect(rows[0]?.detail).toBe('Mifflin–St Jeor: 83 kg, 182 cm, 35 years, male');
    expect(rows[1]?.detail).toBe('Sedentary (mostly sitting): × 1.2');
    expect(rows[3]?.detail).toBe('Lose 0.5 kg per week (7,700 kcal per kg)');
    expect(rows[4]?.detail).toContain('never goes below 1,822 kcal');
  });

  it('shows resting energy, the measured share and medication, and leaves out a floor that didn’t apply', () => {
    const measured: DailyNutritionTarget = {
      ...target,
      totalKcal: 2250,
      medicationKcal: -150,
      restingKcal: 2100,
      tdeeKcal: 2400,
      breakdown: {
        ...target.breakdown,
        bmr: { ...target.breakdown.bmr, formula: 'katch_mcardle', bodyFatPercent: 18 },
        activity: { source: 'measure', level: null, basis: 'resting', basisKcal: 2100, factor: null, addedKcal: 300 },
        goal: { goal: 'maintain', paceKgPerWeek: 0, kcal: 0 },
        floor: { kcal: 1822, addedKcal: 0 },
      },
    };
    const rows = breakdownRows(measured, 0.7);
    expect(summary(rows)).toEqual([
      ['bmr', 1822],
      ['resting', 2100],
      ['activity', 300],
      ['tdee', 2400],
      ['goal', 0],
      ['medication', -150],
      ['total', 2250],
    ]);
    expect(rows[0]?.detail).toBe('Katch–McArdle: 83 kg at 18 % body fat');
    expect(rows[2]?.detail).toBe('70 % of the measured active calories');
    expect(rows[4]?.detail).toBe('Keep your weight');
  });

  it('names the factor of a measured goal without activity data', () => {
    const fallback = breakdownRows({
      ...target,
      breakdown: { ...target.breakdown, activity: { ...target.breakdown.activity, source: 'measure', level: null } },
    });
    expect(fallback[1]?.detail).toBe('No active calories from Apple Health yet: × 1.2');
  });
});
