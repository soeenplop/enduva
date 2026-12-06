import * as z from 'zod';

// Food catalog (task 3.1): a collection of separately maintained datasets, searched together. A food is referenced
// as `(source, ref)`, the dataset and its own key (the BLS code for `bls`). The value lists match the database checks
// (packages/db/src/schema/food.ts).

export const FOOD_SEARCH_MAX_LIMIT = 50;

export const FoodSource = z.enum(['bls']).meta({ id: 'FoodSource', description: 'The dataset a food comes from' });
export type FoodSource = z.output<typeof FoodSource>;
export const FoodLocale = z.enum(['de', 'en']).meta({ id: 'FoodLocale' });
export const ServingUnit = z
  .enum(['piece', 'slice', 'portion', 'cup', 'glass', 'tablespoon', 'teaspoon', 'handful'])
  .meta({ id: 'ServingUnit', description: 'What one serving is; clients translate it' });
export type ServingUnit = z.output<typeof ServingUnit>;

/** How a dataset must be credited wherever its foods are shown (licence obligations, docs/plan/02-architecture.md). */
export const FoodAttribution = z
  .object({
    source: FoodSource,
    /** The dataset's name, e.g. "Bundeslebensmittelschlüssel (BLS) 4.0". */
    name: z.string(),
    publisher: z.string(),
    licence: z.string(),
    licenceUrl: z.url(),
    url: z.url(),
    /** true: we changed the data (CC BY: changes must be indicated); the data-sources page says how. */
    modified: z.boolean(),
  })
  .meta({ id: 'FoodAttribution' });
export type FoodAttribution = z.output<typeof FoodAttribution>;

export const FOOD_ATTRIBUTIONS: Readonly<Record<FoodSource, FoodAttribution>> = {
  bls: {
    source: 'bls',
    name: 'Bundeslebensmittelschlüssel (BLS) 4.0',
    publisher: 'Max Rubner-Institut',
    licence: 'CC BY 4.0',
    licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
    url: 'https://blsdb.de',
    modified: true,
  },
};

const amount = z.number().nullable();
/** Per 100 g edible portion. `null`: the dataset has no value (not the same as 0). */
export const FoodNutrients = z
  .object({
    energyKcal: amount,
    energyKj: amount,
    /** g */
    protein: amount,
    /** g */
    fat: amount,
    /** g */
    saturatedFat: amount,
    /** g, available carbohydrate */
    carbohydrate: amount,
    /** g */
    sugar: amount,
    /** g */
    fibre: amount,
    /** g */
    salt: amount,
    /** g */
    water: amount,
    /** g */
    alcohol: amount,
  })
  .meta({ id: 'FoodNutrients' });
export type FoodNutrients = z.output<typeof FoodNutrients>;

/** A search hit: name in the requested locale (else the other one) and the main values per 100 g. */
export const FoodSummary = z
  .object({
    source: FoodSource,
    ref: z.string(),
    /** Locale of `name`. */
    locale: FoodLocale,
    name: z.string(),
    energyKcal: amount,
    protein: amount,
    carbohydrate: amount,
    fat: amount,
  })
  .meta({ id: 'FoodSummary' });
export type FoodSummary = z.output<typeof FoodSummary>;

export const FoodServing = z.object({ unit: ServingUnit, grams: z.number() }).meta({ id: 'FoodServing' });

export const Food = z
  .object({
    source: FoodSource,
    ref: z.string(),
    locale: FoodLocale,
    name: z.string(),
    /** The dataset's own note on the food, in its language. */
    note: z.string().nullable(),
    nutrients: FoodNutrients,
    servings: z.array(FoodServing),
    attribution: FoodAttribution,
  })
  .meta({ id: 'Food' });
export type Food = z.output<typeof Food>;

export const FoodSearchQuery = z.strictObject({
  q: z.string().trim().min(1).max(100).meta({ description: 'Words of a food name or alias, in German or English' }),
  /** Locale of the names; default: the profile's, else `en`. */
  locale: FoodLocale.optional(),
  limit: z.coerce.number().int().min(1).max(FOOD_SEARCH_MAX_LIMIT).optional(),
});
export type FoodSearchQuery = z.output<typeof FoodSearchQuery>;

export const FoodSearchResult = z
  .object({
    items: z.array(FoodSummary).meta({ description: 'Best match first, across all datasets' }),
    /** Attribution of every dataset in `items`; show it with the results. */
    attributions: z.array(FoodAttribution),
  })
  .meta({ id: 'FoodSearchResult' });
export type FoodSearchResult = z.output<typeof FoodSearchResult>;

export const FoodQuery = z.strictObject({ locale: FoodLocale.optional() });
