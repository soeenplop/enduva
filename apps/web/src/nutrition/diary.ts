import type {
  CustomFood,
  DiaryMeal,
  DiaryNutrients,
  DiaryRecent,
  Food,
  FoodBasis,
  ServingUnit,
} from '@enduva/api-client';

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
  readonly imageUrl?: string | undefined;
  readonly quantity?: string | null;
  readonly designation?: string | null | undefined;
  readonly basis: FoodBasis;
  readonly nutrients: Partial<Nutrients>;
  readonly servings: readonly { readonly unit: ServingUnit; readonly grams: number }[];
}

export const fromCatalog = (food: Food): LoggableFood => ({
  source: food.source,
  ref: food.ref,
  name: food.name,
  brand: food.brand,
  quantity: food.quantity,
  designation: food.designation ?? food.note,
  imageUrl: food.imageUrl,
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

/**
 * The whole package, can or jar (issue #676): 1 × the food's `package` serving, with the g or ml it stands for.
 * Undefined unless the food knows its package size.
 */
export function wholePackage(
  food: Pick<LoggableFood, 'servings'>,
): { readonly portion: Portion; readonly amount: number } | undefined {
  const portion: Portion = { unit: 'package', count: 1 };
  const amount = portionAmount(food, portion);
  return amount === undefined || !(amount > 0) ? undefined : { portion, amount };
}

/** Whether the chosen unit and count are exactly one whole package. */
export const isWholePackage = (unit: Portion['unit'], count: number | undefined) =>
  unit === 'package' && count !== undefined && Math.abs(count - 1) < 1e-6;

/** Quick-pick serving counts shown alongside the quantity field whenever a serving unit is active. */
export const QUICK_SERVING_COUNTS = [
  { label: '¼', value: 0.25 },
  { label: '½', value: 0.5 },
  { label: '1', value: 1 },
  { label: '2', value: 2 },
  { label: '3', value: 3 },
] as const;

const UNICODE_FRACTIONS: ReadonlyMap<string, number> = new Map([
  ['¼', 1 / 4],
  ['½', 1 / 2],
  ['¾', 3 / 4],
  ['⅓', 1 / 3],
  ['⅔', 2 / 3],
  ['⅛', 1 / 8],
  ['⅜', 3 / 8],
  ['⅝', 5 / 8],
  ['⅞', 7 / 8],
]);

const roundQuantity = (value: number) => Math.round(value * 10_000) / 10_000;

/**
 * Parses a positive quantity from user input: decimals with `.` or `,`, ASCII fractions (`1/2`, `1 1/2`), and Unicode
 * vulgar fractions (`¼`, `½`, `1¼`, `1 ½`). Returns `undefined` for empty, zero, negative, non-finite or malformed
 * input.
 */
export function parseQuantity(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (trimmed === '') return undefined;

  if (/^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(trimmed)) {
    const value = Number(trimmed.replace(',', '.'));
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }

  const singleUnicode = UNICODE_FRACTIONS.get(trimmed);
  if (singleUnicode !== undefined) return roundQuantity(singleUnicode);

  const mixedUnicode = /^(\d+)\s*([¼½¾⅓⅔⅛⅜⅝⅞])$/.exec(trimmed);
  if (mixedUnicode !== null) {
    const whole = Number(mixedUnicode[1]);
    const frac = UNICODE_FRACTIONS.get(mixedUnicode[2]!);
    if (frac === undefined) return undefined;
    const value = roundQuantity(whole + frac);
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }

  const simpleFraction = /^(\d+)\s*[/⁄]\s*(\d+)$/.exec(trimmed);
  if (simpleFraction !== null) {
    const num = Number(simpleFraction[1]);
    const den = Number(simpleFraction[2]);
    if (den <= 0) return undefined;
    const value = roundQuantity(num / den);
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }

  const mixedFraction = /^(\d+)\s+(\d+)\s*[/⁄]\s*(\d+)$/.exec(trimmed);
  if (mixedFraction !== null) {
    const whole = Number(mixedFraction[1]);
    const num = Number(mixedFraction[2]);
    const den = Number(mixedFraction[3]);
    if (num <= 0 || den <= 0) return undefined;
    const value = roundQuantity(whole + num / den);
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }

  return undefined;
}

/**
 * Picks the initial portion when opening a food to log:
 * 1. The user's last-logged serving (if the food still has it), else their last-logged base amount.
 * 2. 1 `portion` if the food defines a `portion` serving.
 * 3. 100 g/ml (so a package-only food never silently defaults to a whole package).
 */
export function defaultPortion(
  food: Pick<LoggableFood, 'servings'>,
  lastLogged?: Pick<DiaryRecent, 'amount' | 'servingUnit' | 'servingCount'>,
): Portion {
  if (lastLogged !== undefined) {
    if (
      lastLogged.servingUnit != null &&
      lastLogged.servingCount != null &&
      Number.isFinite(lastLogged.servingCount) &&
      lastLogged.servingCount > 0 &&
      food.servings.some((s) => s.unit === lastLogged.servingUnit)
    ) {
      return { unit: lastLogged.servingUnit, count: lastLogged.servingCount };
    }
    if (Number.isFinite(lastLogged.amount) && lastLogged.amount > 0) {
      return { unit: 'base', amount: lastLogged.amount };
    }
  }
  if (food.servings.some((s) => s.unit === 'portion')) {
    return { unit: 'portion', count: 1 };
  }
  return { unit: 'base', amount: 100 };
}

/**
 * Formats a numeric quantity for a text input without losing saved precision (e.g. `0.25`, `12.345678`, `100`),
 * expanding small scientific-notation values (`1e-7` → `0.0000001`) so `parseQuantity` round-trips them losslessly.
 */
export function formatQuantityInput(value: number): string {
  if (!Number.isFinite(value)) return '';
  const text = String(value);
  const match = /^(-?)(\d+)(?:\.(\d+))?[eE]-(\d+)$/.exec(text);
  if (match === null) return text;
  const [, sign, intPart, fracPart = '', expStr] = match;
  const exp = Number(expStr);
  const digits = `${intPart}${fracPart}`;
  if (exp >= intPart!.length) {
    return `${sign}0.${'0'.repeat(exp - intPart!.length)}${digits}`;
  }
  const split = intPart!.length - exp;
  return `${sign}${digits.slice(0, split)}.${digits.slice(split)}`;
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

/** The food an entry was logged from; undefined for a quick-add or a dish portion. */
export function entryFoodRef(
  entry: Readonly<{ foodSource?: LoggableFood['source'] | null; foodRef?: string | null }>,
): { readonly source: LoggableFood['source']; readonly ref: string } | undefined {
  return entry.foodSource == null || entry.foodRef == null
    ? undefined
    : { source: entry.foodSource, ref: entry.foodRef };
}

/**
 * What an entry's header shows: the food as read now (photo, designation, brand and package size), else the stored
 * name with the illustration (the food is gone or unreachable).
 */
export function entryFoodView(entry: Readonly<{ name?: string | null }>, food: LoggableFood | undefined) {
  return {
    name: food?.name ?? entry.name ?? '',
    imageUrl: food?.imageUrl,
    designation: food?.designation ?? undefined,
    details: [food?.brand ?? (food?.source === 'bls' ? 'BLS' : null), food?.quantity].filter(
      (value): value is string => typeof value === 'string' && value !== '',
    ),
  };
}
