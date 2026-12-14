// The recipe and dish pages' helpers (task 3.9): shares shown as fractions, ingredient amounts that scale their
// snapshot, and the yield fields.
import type { DiaryRecent, Dish, DishIngredient } from '@enduva/api-client';
import { describe, expect, it } from 'vitest';
import { fractionLabel, fromRows, parseYield, remainderText, toRows, withIngredients } from '../src/nutrition/Dishes';
import { fromRecent } from '../src/nutrition/IngredientPicker';

const beans: DishIngredient = {
  foodSource: null,
  foodRef: null,
  name: 'Beans',
  amount: 400,
  amountUnit: 'g',
  nutrients: { energyKcal: 360, protein: 24, fat: null },
};

describe('fractionLabel', () => {
  it('shows common fractions as glyphs and anything else as a percentage', () => {
    expect(fractionLabel(0.25)).toBe('¼');
    expect(fractionLabel(0.3333)).toBe('⅓');
    expect(fractionLabel(0.75)).toBe('¾');
    expect(fractionLabel(1)).toBe('1');
    expect(fractionLabel(0.6)).toMatch(/^60\s?%$/);
  });
});

describe('ingredient rows', () => {
  it('keeps an unchanged row as it was and scales the snapshot of a changed amount', () => {
    const rows = toRows([beans]);
    expect(fromRows(rows)).toEqual([beans]);
    const halved = fromRows([{ ...rows[0]!, amount: '200' }]);
    expect(halved).toEqual([
      { ...beans, amount: 200, nutrients: expect.objectContaining({ energyKcal: 180, protein: 12, fat: null }) },
    ]);
  });

  it('refuses an invalid or too large amount', () => {
    const [row] = toRows([beans]);
    expect(fromRows([{ ...row!, amount: '' }])).toBeUndefined();
    expect(fromRows([{ ...row!, amount: '-5' }])).toBeUndefined();
    expect(fromRows([{ ...row!, amount: '20000' }])).toBeUndefined();
  });
});

describe('parseYield', () => {
  it('takes empty fields as unknown and checks the ranges', () => {
    expect(parseYield({ servings: '', totalGrams: '' })).toEqual({ servings: null, totalGrams: null });
    expect(parseYield({ servings: '4', totalGrams: '1600,5' })).toEqual({ servings: 4, totalGrams: 1600.5 });
    expect(parseYield({ servings: '0', totalGrams: '' })).toBeUndefined();
    expect(parseYield({ servings: '101', totalGrams: '' })).toBeUndefined();
    expect(parseYield({ servings: '', totalGrams: '60000' })).toBeUndefined();
  });
});

describe('remainderText', () => {
  it('says what is left as a share, servings and grams', () => {
    const dish = { remainingFraction: 0.25, servings: 4, totalGrams: 1600, ingredients: [beans] } as Dish;
    expect(remainderText(dish)).toBe('¼ left · 1 serving · 400 g');
    expect(remainderText({ ...dish, servings: null, totalGrams: null })).toBe('¼ left · 100 g');
  });
});

describe('adding ingredients as in the diary (#649)', () => {
  it('adds several ingredients at once, as a recognition does, up to the 50 the API allows', () => {
    const rows = toRows([beans]);
    const added = withIngredients(rows, [
      { ...beans, name: 'Rice' },
      { ...beans, name: 'Corn' },
    ]);
    expect(added.map((row) => row.base.name)).toEqual(['Beans', 'Rice', 'Corn']);
    expect(new Set(added.map((row) => row.key)).size).toBe(3);
    const many = Array.from({ length: 60 }, (_, i) => ({ ...beans, name: `Food ${i}` }));
    const capped = withIngredients(rows, many);
    expect(capped).toHaveLength(50);
    expect(capped.at(-1)?.base.name).toBe('Food 48');
  });

  it('takes a recent food as last logged, with its amount and snapshot', () => {
    const recent = {
      foodSource: 'bls',
      foodRef: 'B123',
      name: 'Oat flakes',
      amount: 60,
      amountUnit: 'g',
      servingUnit: null,
      servingCount: null,
      nutrients: { energyKcal: 220, protein: 8 },
      lastDate: '2026-12-01',
    } as DiaryRecent;
    expect(fromRecent(recent)).toEqual({
      foodSource: 'bls',
      foodRef: 'B123',
      name: 'Oat flakes',
      amount: 60,
      amountUnit: 'g',
      nutrients: { energyKcal: 220, protein: 8 },
    });
  });
});
