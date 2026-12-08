import { describe, expect, it } from 'vitest';
import {
  addDays,
  editedSnapshot,
  isDay,
  localDay,
  portionAmount,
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
