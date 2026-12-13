import { describe, expect, it } from 'vitest';

import {
  dishNutrients,
  dishWeightGrams,
  type DishYield,
  hasLeftover,
  nutrientsPerServing,
  portionAmount,
  portionFraction,
  remainingFraction,
  scaleDishNutrients,
  sumNutrients,
} from '../src/index.js';

const chili: DishYield = {
  ingredients: [
    { amount: 500, nutrients: { energyKcal: 1250, protein: 100, fat: 90 } },
    { amount: 400, nutrients: { energyKcal: 360, protein: 24, fat: null } },
    { amount: 100, nutrients: { energyKcal: 40.005 } },
  ],
  servings: 4,
  totalGrams: 1600,
};

describe('dish nutrients', () => {
  it('sums the ingredient snapshots, keeping unknown apart from 0', () => {
    expect(dishNutrients(chili)).toMatchObject({ energyKcal: 1650.01, protein: 124, fat: 90, salt: null });
    expect(sumNutrients([])).toMatchObject({ energyKcal: null });
    expect(sumNutrients([{ fat: 0 }, { fat: null }])).toMatchObject({ fat: 0 });
  });

  it('scales and divides into servings', () => {
    expect(scaleDishNutrients({ energyKcal: 1000, protein: null }, 0.25)).toMatchObject({
      energyKcal: 250,
      protein: null,
    });
    expect(nutrientsPerServing(chili)).toMatchObject({ energyKcal: 412.5, protein: 31 });
    expect(nutrientsPerServing({ ...chili, servings: null })).toBeNull();
  });

  it('weighs the cooked batch, falling back to the raw ingredients', () => {
    expect(dishWeightGrams(chili)).toBe(1600);
    expect(dishWeightGrams({ ...chili, totalGrams: null })).toBe(1000);
    expect(dishWeightGrams({ ingredients: [], servings: 2, totalGrams: null })).toBeNull();
  });
});

describe('portions', () => {
  it('turns a fraction, servings or grams into a share', () => {
    expect(portionFraction(chili, { kind: 'fraction', value: 0.75 })).toBe(0.75);
    expect(portionFraction(chili, { kind: 'servings', value: 1 })).toBe(0.25);
    expect(portionFraction(chili, { kind: 'grams', value: 400 })).toBe(0.25);
    expect(portionFraction(chili, { kind: 'servings', value: 4 / 3 })).toBe(0.3333);
  });

  it('refuses what it cannot compute', () => {
    expect(portionFraction({ ...chili, servings: null }, { kind: 'servings', value: 1 })).toBeUndefined();
    expect(portionFraction({ ingredients: [], servings: 1, totalGrams: null }, { kind: 'grams', value: 1 })).toBe(
      undefined,
    );
    expect(portionFraction(chili, { kind: 'fraction', value: 0 })).toBeUndefined();
    expect(portionFraction(chili, { kind: 'fraction', value: 1.2 })).toBeUndefined();
    expect(portionFraction(chili, { kind: 'grams', value: 2000 })).toBeUndefined();
    expect(portionFraction(chili, { kind: 'grams', value: Number.NaN })).toBeUndefined();
  });

  it('computes the portion’s snapshot, grams and servings', () => {
    expect(portionAmount(chili, 0.25)).toMatchObject({
      fraction: 0.25,
      grams: 400,
      servings: 1,
      nutrients: { energyKcal: 412.5, protein: 31, fat: 22.5, salt: null },
    });
    expect(portionAmount({ ingredients: [], servings: null, totalGrams: null }, 0.5)).toMatchObject({
      grams: null,
      servings: null,
    });
  });
});

describe('remainder', () => {
  it('is 1 minus the eaten shares, clamped to [0, 1]', () => {
    expect(remainingFraction([])).toBe(1);
    expect(remainingFraction([0.25, 0.5])).toBe(0.25);
    // Two devices logged offline more than the whole dish.
    expect(remainingFraction([0.75, 0.75])).toBe(0);
  });

  it('treats a rounding crumb as eaten up', () => {
    const left = remainingFraction([0.3333, 0.3333, 0.3333]);
    expect(left).toBe(0.0001);
    expect(hasLeftover(left)).toBe(false);
    expect(hasLeftover(0.25)).toBe(true);
  });
});
