import { describe, expect, it } from 'vitest';
import {
  addDays,
  defaultPortion,
  editedSnapshot,
  entryFoodRef,
  entryFoodView,
  formatQuantityInput,
  isDay,
  localDay,
  parseQuantity,
  portionAmount,
  QUICK_SERVING_COUNTS,
  scaleNutrients,
  snapshot,
} from '../src/nutrition/diary';

describe('nutrient snapshot', () => {
  const bread = { energyKcal: 218, energyKj: 913, protein: 7.4, fat: 1.2, carbohydrate: 41.3, salt: null };

  it('scales the values per 100 g to the logged amount, keeping unknown values unknown', () => {
    const logged = snapshot(bread, 45);
    expect(logged.energyKcal).toBe(98.1);
    expect(logged.energyKj).toBe(410.85);
    expect(logged.protein).toBe(3.33);
    expect(logged.carbohydrate).toBe(18.59);
    expect(logged.salt).toBeNull();
    // Fields the food doesn't list at all are unknown too.
    expect(logged.alcohol).toBeNull();
  });

  it('recomputes an edited amount from the food, not from the rounded snapshot', () => {
    const food = { energyKcal: 149, protein: 12.345 };
    const oneGram = snapshot(food, 1);
    expect(oneGram.energyKcal).toBe(1.49);
    expect(editedSnapshot(oneGram, 1, 100, food).energyKcal).toBe(149);
    expect(editedSnapshot(oneGram, 1, 100, food).protein).toBe(12.35);
  });

  it('keeps the stored snapshot exactly when the amount stays, even if the food changed since logging', () => {
    const logged = snapshot({ energyKcal: 149, protein: 12.3 }, 40);
    const changedFood = { energyKcal: 180, protein: 9 };
    // Moved to another meal: same amount, so the logged nutrients stay as they were.
    expect(editedSnapshot(logged, 40, 40, changedFood)).toBe(logged);
    expect(editedSnapshot(logged, 40, 40, changedFood)).toEqual({ ...logged, energyKcal: 59.6, protein: 4.92 });
    // A new amount takes the food's current values.
    expect(editedSnapshot(logged, 40, 80, changedFood).energyKcal).toBe(144);
  });

  it('scales the stored snapshot when the food is gone, with two decimals keeping it close', () => {
    const oneGram = snapshot({ energyKcal: 149 }, 1);
    expect(editedSnapshot(oneGram, 1, 100, undefined).energyKcal).toBe(149);
    expect(editedSnapshot(snapshot({ energyKcal: 149 }, 3), 3, 100, undefined).energyKcal).toBeCloseTo(149, 0);
  });

  it('scales a snapshot again when an entry’s amount changes', () => {
    const logged = snapshot(bread, 50);
    expect(scaleNutrients(logged, 2).energyKcal).toBe(218);
    expect(scaleNutrients(logged, 2).protein).toBe(7.4);
  });
});

describe('portions', () => {
  const food = { servings: [{ unit: 'slice' as const, grams: 45 }] };

  it('turns servings into grams and passes grams through', () => {
    expect(portionAmount(food, { unit: 'slice', count: 2 })).toBe(90);
    expect(portionAmount(food, { unit: 'slice', count: 1.5 })).toBe(67.5);
    expect(portionAmount(food, { unit: 'base', amount: 120 })).toBe(120);
  });

  it('has no amount for a serving the food lacks', () => {
    expect(portionAmount(food, { unit: 'cup', count: 1 })).toBeUndefined();
  });
});

describe('parseQuantity', () => {
  it('parses decimals with dot or comma', () => {
    expect(parseQuantity('100')).toBe(100);
    expect(parseQuantity(' 0.25 ')).toBe(0.25);
    expect(parseQuantity('0,5')).toBe(0.5);
    expect(parseQuantity('1.5')).toBe(1.5);
    expect(parseQuantity(',75')).toBe(0.75);
  });

  it('parses ASCII and Unicode simple fractions', () => {
    expect(parseQuantity('1/4')).toBe(0.25);
    expect(parseQuantity('1/2')).toBe(0.5);
    expect(parseQuantity('3/4')).toBe(0.75);
    expect(parseQuantity('1/3')).toBe(0.3333);
    expect(parseQuantity('2/3')).toBe(0.6667);
    expect(parseQuantity('1/8')).toBe(0.125);
    expect(parseQuantity('1 / 2')).toBe(0.5);
    expect(parseQuantity('1⁄4')).toBe(0.25);
    expect(parseQuantity('¼')).toBe(0.25);
    expect(parseQuantity('½')).toBe(0.5);
    expect(parseQuantity('¾')).toBe(0.75);
    expect(parseQuantity('⅓')).toBe(0.3333);
    expect(parseQuantity('⅔')).toBe(0.6667);
    expect(parseQuantity('⅛')).toBe(0.125);
  });

  it('parses mixed numbers', () => {
    expect(parseQuantity('1 1/2')).toBe(1.5);
    expect(parseQuantity('2 3/4')).toBe(2.75);
    expect(parseQuantity('1¼')).toBe(1.25);
    expect(parseQuantity('1 ½')).toBe(1.5);
  });

  it('rejects empty, zero, negative, non-finite and malformed inputs', () => {
    for (const raw of [
      '',
      '   ',
      '0',
      '0.0',
      '-1',
      '-0.5',
      '-1/2',
      '1/0',
      '0/2',
      '1 0/2',
      '1 1/0',
      '1/2 abc',
      '1/2/3',
      '1.2.3',
      'abc',
      'NaN',
      'Infinity',
      '1e3',
      'constructor',
      '__proto__',
      'toString',
    ]) {
      expect(parseQuantity(raw), raw).toBeUndefined();
    }
  });
});

describe('defaultPortion', () => {
  const portionAndPackage = {
    servings: [
      { unit: 'portion' as const, grams: 60 },
      { unit: 'package' as const, grams: 500 },
    ],
  };
  const packageOnly = { servings: [{ unit: 'package' as const, grams: 400 }] };
  const noServings = { servings: [] };

  it('restores the last-logged serving when the food still offers it', () => {
    expect(defaultPortion(portionAndPackage, { amount: 250, servingUnit: 'package', servingCount: 0.5 })).toEqual({
      unit: 'package',
      count: 0.5,
    });
  });

  it('restores the last-logged base amount when last logged in g/ml', () => {
    expect(defaultPortion(portionAndPackage, { amount: 75, servingUnit: null, servingCount: null })).toEqual({
      unit: 'base',
      amount: 75,
    });
  });

  it('falls back to the last-logged base amount when the previously logged serving was removed', () => {
    expect(defaultPortion(packageOnly, { amount: 60, servingUnit: 'portion', servingCount: 1 })).toEqual({
      unit: 'base',
      amount: 60,
    });
  });

  it('defaults to 1 portion when never logged and the food has a portion serving', () => {
    expect(defaultPortion(portionAndPackage)).toEqual({ unit: 'portion', count: 1 });
  });

  it('falls back to 100 g/ml for a package-only food when never logged', () => {
    expect(defaultPortion(packageOnly)).toEqual({ unit: 'base', amount: 100 });
  });

  it('falls back to 100 g/ml when the food has no servings', () => {
    expect(defaultPortion(noServings)).toEqual({ unit: 'base', amount: 100 });
  });
});

describe('formatQuantityInput and QUICK_SERVING_COUNTS', () => {
  it('preserves saved precision and round-trips through parseQuantity', () => {
    for (const value of [0.25, 0.5, 1, 100, 12.345678, 0.333333, 1e-7, 1.25e-7]) {
      const formatted = formatQuantityInput(value);
      expect(parseQuantity(formatted), String(value)).toBe(value);
    }
    expect(formatQuantityInput(0.25)).toBe('0.25');
    expect(formatQuantityInput(12.345678)).toBe('12.345678');
    expect(formatQuantityInput(1e-7)).toBe('0.0000001');
  });

  it('exposes the five quick serving presets', () => {
    expect(QUICK_SERVING_COUNTS.map((preset) => preset.value)).toEqual([0.25, 0.5, 1, 2, 3]);
  });
});

describe('days', () => {
  it('steps across month, year and DST boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-03-29', 1)).toBe('2026-03-30');
  });

  it('accepts only real calendar days', () => {
    expect(isDay('2026-12-08')).toBe(true);
    expect(isDay('2028-02-29')).toBe(true);
    expect(isDay('2026-13-01')).toBe(false);
    expect(isDay('2026-02-31')).toBe(false);
    expect(isDay('2026-02-29')).toBe(false);
    expect(isDay('2026-04-31')).toBe(false);
    expect(isDay('yesterday')).toBe(false);
    expect(isDay(undefined)).toBe(false);
  });

  it('takes the day in the given time zone', () => {
    const lateUtc = new Date('2026-12-07T23:30:00Z');
    expect(localDay(lateUtc, 'Europe/Berlin')).toBe('2026-12-08');
    expect(localDay(lateUtc, 'America/New_York')).toBe('2026-12-07');
  });
});

describe('entry food', () => {
  const skyr = {
    source: 'off' as const,
    ref: '3329770077003',
    name: 'Skyr nature',
    brand: 'Yoplait',
    quantity: '800 g',
    designation: 'Strained yoghurt',
    imageUrl: 'https://tiles.enduva.de/images/products/332/977/007/7003/front_fr.4.200.jpg',
    basis: 'g' as const,
    nutrients: { energyKcal: 57 },
    servings: [],
  };

  it('refers to the logged food, not to a quick-add or a dish portion', () => {
    expect(entryFoodRef({ foodSource: 'off', foodRef: skyr.ref })).toEqual({ source: 'off', ref: skyr.ref });
    expect(entryFoodRef({ foodSource: null, foodRef: null })).toBeUndefined();
    expect(entryFoodRef({})).toBeUndefined();
  });

  it('shows the food as read now: photo, designation, brand and package size', () => {
    expect(entryFoodView({ name: 'Skyr' }, skyr)).toEqual({
      name: 'Skyr nature',
      imageUrl: skyr.imageUrl,
      designation: 'Strained yoghurt',
      details: ['Yoplait', '800 g'],
    });
    expect(entryFoodView({ name: 'Bread' }, { ...skyr, source: 'bls', brand: null, quantity: null }).details).toEqual([
      'BLS',
    ]);
  });

  it('falls back to the stored name without a photo while the food is unreachable', () => {
    expect(entryFoodView({ name: 'Skyr' }, undefined)).toEqual({
      name: 'Skyr',
      imageUrl: undefined,
      designation: undefined,
      details: [],
    });
  });
});
