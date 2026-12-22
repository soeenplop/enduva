/**
 * Combining logged foods into a dish afterwards (#675): the selected diary entries become the ingredients of a new
 * dish, which one entry then eats whole in their place, so the day's totals stay the same. Server, web and iPhone use
 * the same rules; the iPhone offline.
 */

/** Fewest entries a combine takes: one food is not a dish. */
export const COMBINE_MIN_ENTRIES = 2;
/** Most entries a combine takes: a dish's ingredient limit (`RECIPE_MAX_INGREDIENTS`). */
export const COMBINE_MAX_ENTRIES = 50;
/** Longest dish name (the dish's `name`). */
export const DISH_TITLE_MAX_LENGTH = 200;

/** The fields of a diary entry a combine reads. */
export interface CombinableEntry<N> {
  readonly foodSource: 'bls' | 'off' | 'custom' | null;
  readonly foodRef: string | null;
  readonly name: string | null;
  readonly amount: number | null;
  readonly amountUnit: 'g' | 'ml' | null;
  readonly nutrients: N;
  readonly dishId: string | null;
}

/** A dish ingredient made from an entry: its food, name, amount and nutrient snapshot as logged. */
export interface CombinedIngredient<N> {
  readonly foodSource: 'bls' | 'off' | 'custom' | null;
  readonly foodRef: string | null;
  readonly name: string;
  readonly amount: number;
  readonly amountUnit: 'g' | 'ml';
  readonly nutrients: N;
}

/**
 * Whether the entry can become an ingredient: it has a name and an amount (a logged food, or a named quick-add with an
 * amount) and isn't itself a portion of a dish.
 */
export function isCombinable<N>(entry: CombinableEntry<N>): boolean {
  return (
    entry.dishId === null &&
    entry.name !== null &&
    entry.name.trim() !== '' &&
    entry.amount !== null &&
    entry.amount > 0 &&
    entry.amountUnit !== null
  );
}

/**
 * The ingredients of the dish the entries make, in their order; undefined when there are too few or too many, or one
 * of them can't be combined (`isCombinable`).
 */
export function combineEntries<N>(entries: readonly CombinableEntry<N>[]): CombinedIngredient<N>[] | undefined {
  if (entries.length < COMBINE_MIN_ENTRIES || entries.length > COMBINE_MAX_ENTRIES) return undefined;
  if (!entries.every(isCombinable)) return undefined;
  return entries.map((entry) => ({
    foodSource: entry.foodSource,
    foodRef: entry.foodSource === null ? null : entry.foodRef,
    name: entry.name!.trim(),
    amount: entry.amount!,
    amountUnit: entry.amountUnit!,
    nutrients: entry.nutrients,
  }));
}

/**
 * The dish name when the AI can't suggest one (no consent, not configured, offline or a failure): the first two
 * distinct food names, and how many more there are, e.g. "Oats & Milk +2". Empty without names.
 */
export function fallbackDishTitle(names: readonly string[]): string {
  const distinct: string[] = [];
  for (const raw of names) {
    const name = raw.trim();
    if (name !== '' && !distinct.some((seen) => seen.toLowerCase() === name.toLowerCase())) distinct.push(name);
  }
  const head = distinct.slice(0, 2).join(' & ');
  const title = distinct.length > 2 ? `${head} +${distinct.length - 2}` : head;
  return title.length <= DISH_TITLE_MAX_LENGTH ? title : `${title.slice(0, DISH_TITLE_MAX_LENGTH - 1).trimEnd()}…`;
}
