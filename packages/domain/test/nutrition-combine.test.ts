import { describe, expect, it } from 'vitest';

import {
  type CombinableEntry,
  combineEntries,
  dishNutrients,
  fallbackDishTitle,
  isCombinable,
  portionAmount,
} from '../src/index.js';

type Nutrients = { energyKcal: number | null; protein: number | null };

const entry = (overrides: Partial<CombinableEntry<Nutrients>> = {}): CombinableEntry<Nutrients> => ({
  foodSource: 'bls',
  foodRef: 'C133000',
  name: 'Haferflocken',
  amount: 60,
  amountUnit: 'g',
  nutrients: { energyKcal: 222.6, protein: 8.07 },
  dishId: null,
  ...overrides,
});

describe('combining logged foods into a dish', () => {
  it('turns each entry into an ingredient with its food, amount and snapshot', () => {
    const milk = entry({ foodSource: 'off', foodRef: '4000', name: ' Milch ', amount: 200, amountUnit: 'ml' });
    const ingredients = combineEntries([entry(), milk]);
    expect(ingredients).toEqual([
      {
        foodSource: 'bls',
        foodRef: 'C133000',
        name: 'Haferflocken',
        amount: 60,
        amountUnit: 'g',
        nutrients: { energyKcal: 222.6, protein: 8.07 },
      },
      {
        foodSource: 'off',
        foodRef: '4000',
        name: 'Milch',
        amount: 200,
        amountUnit: 'ml',
        nutrients: { energyKcal: 222.6, protein: 8.07 },
      },
    ]);
  });

  it('keeps the totals: the whole dish eaten has the entries’ sums', () => {
    const entries = [
      entry({ nutrients: { energyKcal: 222.6, protein: 8.07 } }),
      entry({
        foodSource: null,
        foodRef: null,
        name: 'Honig',
        amount: 20,
        nutrients: { energyKcal: 61.1, protein: null },
      }),
      entry({ name: 'Banane', amount: 120, nutrients: { energyKcal: 106.8, protein: 1.38 } }),
    ];
    const ingredients = combineEntries(entries)!;
    const whole = portionAmount({ ingredients, servings: null, totalGrams: null }, 1);
    expect(whole.nutrients.energyKcal).toBe(390.5);
    expect(whole.nutrients.protein).toBe(9.45);
    expect(whole.nutrients).toEqual(dishNutrients({ ingredients }));
    // Without a cooked weight, the portion is the raw ingredients' weight.
    expect(whole.grams).toBe(200);
  });

  it('refuses dish portions, entries without an amount or name, and too few or too many entries', () => {
    expect(isCombinable(entry({ foodSource: null, foodRef: null, dishId: 'd', amount: 300 }))).toBe(false);
    expect(isCombinable(entry({ foodSource: null, foodRef: null, amount: null, amountUnit: null }))).toBe(false);
    expect(isCombinable(entry({ foodSource: null, foodRef: null, name: null }))).toBe(false);
    expect(isCombinable(entry({ foodSource: null, foodRef: null, name: '  ' }))).toBe(false);
    expect(combineEntries([entry()])).toBeUndefined();
    expect(combineEntries([entry(), entry({ amount: null, amountUnit: null })])).toBeUndefined();
    expect(combineEntries(Array.from({ length: 51 }, () => entry()))).toBeUndefined();
    expect(combineEntries(Array.from({ length: 50 }, () => entry()))).toHaveLength(50);
  });
});

describe('fallback dish title', () => {
  it('names the first two distinct foods and counts the rest', () => {
    expect(fallbackDishTitle(['Haferflocken', 'Milch'])).toBe('Haferflocken & Milch');
    expect(fallbackDishTitle(['Haferflocken', 'haferflocken ', 'Milch', 'Banane', 'Honig'])).toBe(
      'Haferflocken & Milch +2',
    );
    expect(fallbackDishTitle(['Haferflocken', 'Haferflocken'])).toBe('Haferflocken');
    expect(fallbackDishTitle([])).toBe('');
  });

  it('stays within the dish name’s length', () => {
    const title = fallbackDishTitle(['a'.repeat(150), 'b'.repeat(150)]);
    expect(title).toHaveLength(200);
    expect(title.endsWith('…')).toBe(true);
  });
});
