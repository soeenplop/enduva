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

/** kcal to the whole number, grams to two decimals: enough for sums, no float noise in the payload. */
const round = (key: keyof Nutrients, value: number) =>
  key === 'energyKcal' || key === 'energyKj' ? Math.round(value) : Math.round(value * 100) / 100;

/** Every nutrient times `factor`; unknown (null) stays unknown. */
export function scaleNutrients(nutrients: Partial<Nutrients>, factor: number): Nutrients {
  return Object.fromEntries(
    nutrientKeys.map((key) => {
      const value = nutrients[key];
      return [key, value === null || value === undefined ? null : round(key, value * factor)];
    }),
  ) as Nutrients;
}

/** The snapshot of `amount` g or ml of a food whose nutrients are per 100 g or ml. */
export const snapshot = (per100: Partial<Nutrients>, amount: number) => scaleNutrients(per100, amount / 100);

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

export const isDay = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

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
