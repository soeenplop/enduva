import type { CustomFood, DiaryMeal, DiaryNutrients, Food, FoodBasis, ServingUnit } from '@enduva/api-client';

// The diary's arithmetic (task 3.6): the nutrient snapshot of a logged amount, which the client computes from the
// food's values per 100 g or ml (the API stores it as sent), and local calendar days.

export const meals: readonly DiaryMeal[] = ['breakfast', 'lunch', 'dinner', 'snack'];

export const nutrientKeys = [
  'energyKcal',
  'energyKj',
  'protein',
  'fat',
  'saturatedFat',
  'carbohydrate',
  'sugar',
  'fibre',
  'salt',
  'water',
  'alcohol',
] as const satisfies readonly (keyof DiaryNutrients)[];

export type Nutrients = { [K in (typeof nutrientKeys)[number]]: number | null };

/**
 * Two decimals for every value: enough for sums, no float noise in the payload, and small enough a rounding error that
 * re-scaling a snapshot (when its food is gone) stays close: 1 g of a 149 kcal food is 1.49 kcal, not 1.
 */
const round = (value: number) => Math.round(value * 100) / 100;

/** Every nutrient times `factor`; unknown (null) stays unknown. */
export function scaleNutrients(nutrients: Partial<Nutrients>, factor: number): Nutrients {
  return Object.fromEntries(
    nutrientKeys.map((key) => {
      const value = nutrients[key];
      return [key, value === null || value === undefined ? null : round(value * factor)];
    }),
  ) as Nutrients;
}

/** The snapshot of `amount` g or ml of a food whose nutrients are per 100 g or ml. */
export const snapshot = (per100: Partial<Nutrients>, amount: number) => scaleNutrients(per100, amount / 100);

/**
 * The snapshot of an edited entry. With the same amount (another meal, say) it stays exactly as stored: the snapshot is
 * history, and the food may have changed since. A new amount (the serving count included, which sets the amount) is
 * recomputed from the food's values per 100 g or ml while that food is known (`per100`), else the stored snapshot is
 * scaled by the amounts.
 */
export function editedSnapshot(
  stored: Partial<Nutrients>,
  oldAmount: number,
  amount: number,
  per100: Partial<Nutrients> | undefined,
): Partial<Nutrients> {
  if (amount === oldAmount) return stored;
  return per100 === undefined ? scaleNutrients(stored, amount / oldAmount) : snapshot(per100, amount);
}

/** A food the diary can log: a catalog food or one of the user's custom foods, per 100 g or ml. */
export interface LoggableFood {
  readonly source: 'bls' | 'off' | 'custom';
  readonly ref: string;
  readonly name: string;
  readonly brand: string | null;
  readonly basis: FoodBasis;
  readonly nutrients: Partial<Nutrients>;
  readonly servings: readonly { readonly unit: ServingUnit; readonly grams: number }[];
}

export const fromCatalog = (food: Food): LoggableFood => ({
  source: food.source,
  ref: food.ref,
  name: food.name,
  brand: food.brand,
  basis: food.basis,
  nutrients: food.nutrients,
  servings: food.servings,
});

export const fromCustom = (food: CustomFood): LoggableFood => ({
  source: 'custom',
  ref: food.id,
  name: food.name,
  brand: food.brand ?? null,
  basis: food.basis,
  nutrients: food.nutrients,
  servings: food.servings ?? [],
});

/** How the amount is chosen: grams (or ml) directly, or a count of one of the food's servings. */
export type Portion =
  | { readonly unit: 'base'; readonly amount: number }
  | { readonly unit: ServingUnit; readonly count: number };

/** The amount in g or ml a portion stands for; undefined for a serving the food doesn't have. */
export function portionAmount(food: Pick<LoggableFood, 'servings'>, portion: Portion): number | undefined {
  if (portion.unit === 'base') return portion.amount;
  const serving = food.servings.find((s) => s.unit === portion.unit);
  return serving === undefined ? undefined : Math.round(serving.grams * portion.count * 10) / 10;
}

// Calendar days as `YYYY-MM-DD`, computed in UTC so no time zone or DST shifts them.

/** A real calendar day: `Date` rolls 2026-02-31 into March, so the day must survive the round trip. */
export const isDay = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The day `now` is in `timeZone` (default: the runtime's). */
export function localDay(now = new Date(), timeZone?: string): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
