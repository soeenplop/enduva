/**
 * Recipes and dishes (task 3.9): the arithmetic of a cooked batch. A recipe or dish lists ingredients, each with the
 * nutrient snapshot of its amount; the totals are their sums. A diary entry eats a share of a dish (a fraction, a
 * number of servings or grams), and the dish's remainder is 1 minus the shares of its entries. Server, web and iPhone
 * compute the same values, the iPhone offline.
 */

export const DISH_NUTRIENT_KEYS = [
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
] as const;

export type DishNutrientKey = (typeof DISH_NUTRIENT_KEYS)[number];
/** Nutrient totals; `null` is unknown, not 0. */
export type DishNutrients = { [K in DishNutrientKey]: number | null };

export interface DishIngredientAmount {
  /** Grams, or millilitres (counted as grams for the weight). */
  readonly amount: number;
  /** The snapshot of this amount's nutrients. */
  readonly nutrients: Partial<DishNutrients>;
}

/** What a recipe or dish yields: its ingredients, and servings and/or the total cooked weight. */
export interface DishYield {
  readonly ingredients: readonly DishIngredientAmount[];
  readonly servings: number | null;
  readonly totalGrams: number | null;
}

/** How much of a dish a diary entry eats. */
export type DishPortion =
  | { readonly kind: 'fraction'; readonly value: number }
  | { readonly kind: 'servings'; readonly value: number }
  | { readonly kind: 'grams'; readonly value: number };

/**
 * How far a portion's share may be from the remainder and still count as "the rest": shares are rounded to four
 * decimals, so three thirds leave 0.0001 and a third of a 0.3333 remainder asks for 0.3334. Within this slack the
 * portion takes exactly the remainder (`shareToLog`), so rounding leaves no crumb behind and never logs more food than
 * is left. Not a tolerance for real over-allocation: anything further above the remainder is refused.
 */
export const DISH_SHARE_SLACK = 0.0005;

/** Two decimals, like the diary's snapshots: no float noise in payloads. */
const round2 = (value: number) => Math.round(value * 100) / 100;
/** Shares keep four decimals: a third is 0.3333, three of them leave 0.0001, which counts as nothing. */
const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

/** Sums per nutrient; null where no item has a value. */
export function sumNutrients(items: readonly Partial<DishNutrients>[]): DishNutrients {
  return Object.fromEntries(
    DISH_NUTRIENT_KEYS.map((key) => {
      let total: number | null = null;
      for (const item of items) {
        const value = item[key];
        if (value !== null && value !== undefined) total = (total ?? 0) + value;
      }
      return [key, total === null ? null : round2(total)];
    }),
  ) as DishNutrients;
}

/** Every nutrient times `factor`; unknown stays unknown. */
export function scaleDishNutrients(nutrients: Partial<DishNutrients>, factor: number): DishNutrients {
  return Object.fromEntries(
    DISH_NUTRIENT_KEYS.map((key) => {
      const value = nutrients[key];
      return [key, value === null || value === undefined ? null : round2(value * factor)];
    }),
  ) as DishNutrients;
}

/** The whole batch's nutrients: the sum of its ingredients' snapshots. */
export const dishNutrients = (dish: Pick<DishYield, 'ingredients'>): DishNutrients =>
  sumNutrients(dish.ingredients.map((i) => i.nutrients));

/** One serving's nutrients, or null without a serving count. */
export const nutrientsPerServing = (dish: DishYield): DishNutrients | null =>
  dish.servings === null ? null : scaleDishNutrients(dishNutrients(dish), 1 / dish.servings);

/** The batch's weight in grams: the cooked weight if known, else the raw ingredients' sum; null if neither. */
export function dishWeightGrams(dish: DishYield): number | null {
  if (dish.totalGrams !== null) return dish.totalGrams;
  const raw = dish.ingredients.reduce((sum, i) => sum + i.amount, 0);
  return raw > 0 ? raw : null;
}

/**
 * The share of the dish a portion stands for, rounded to four decimals; undefined when it can't be computed (servings
 * of a dish without a serving count, a non-positive value, or more than the whole dish).
 */
export function portionFraction(dish: DishYield, portion: DishPortion): number | undefined {
  if (!(portion.value > 0) || !Number.isFinite(portion.value)) return undefined;
  let fraction: number;
  if (portion.kind === 'fraction') fraction = portion.value;
  else if (portion.kind === 'servings') {
    if (dish.servings === null) return undefined;
    fraction = portion.value / dish.servings;
  } else {
    const weight = dishWeightGrams(dish);
    if (weight === null) return undefined;
    fraction = portion.value / weight;
  }
  const rounded = round4(fraction);
  return rounded > 0 && rounded <= 1 ? rounded : undefined;
}

/** What is left of a dish after the given shares were eaten: between 0 and 1, four decimals. */
export function remainingFraction(eaten: readonly number[]): number {
  const left = round4(1 - eaten.reduce((sum, share) => sum + share, 0));
  return Math.min(1, Math.max(0, left));
}

/** The dish still has something left to eat: any positive remainder, however small, can be logged as the rest. */
export const hasLeftover = (remaining: number): boolean => remaining > 0;

/**
 * The share to log for a portion of a dish with `remaining` left: the portion's share, or exactly the remainder when
 * the two are within rounding (`DISH_SHARE_SLACK`); undefined when the portion is more than what is left.
 */
export function shareToLog(fraction: number, remaining: number): number | undefined {
  if (!hasLeftover(remaining)) return undefined;
  if (Math.abs(fraction - remaining) <= DISH_SHARE_SLACK) return remaining;
  return fraction < remaining ? fraction : undefined;
}

/** What a share of a dish amounts to: its nutrient snapshot, grams and servings where the dish knows them. */
export interface DishPortionAmount {
  readonly fraction: number;
  readonly nutrients: DishNutrients;
  /** One decimal; null when the dish has no weight. */
  readonly grams: number | null;
  /** Two decimals; null when the dish has no serving count. */
  readonly servings: number | null;
}

export function portionAmount(dish: DishYield, fraction: number): DishPortionAmount {
  const weight = dishWeightGrams(dish);
  return {
    fraction,
    nutrients: scaleDishNutrients(dishNutrients(dish), fraction),
    grams: weight === null ? null : Math.round(weight * fraction * 10) / 10,
    servings: dish.servings === null ? null : round2(dish.servings * fraction),
  };
}
