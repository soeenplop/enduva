import * as z from 'zod';

// Food catalog (task 3.1): a collection of separately maintained datasets, searched together. A food is referenced
// as `(source, ref)`, the dataset and its own key (the BLS code for `bls`, the barcode for `off`). The value lists
// match the database checks (packages/db/src/schema/food.ts).

export const FOOD_SEARCH_MAX_LIMIT = 50;

export const FoodSource = z
  .enum(['bls', 'off'])
  .meta({ id: 'FoodSource', description: 'The dataset a food comes from' });
export type FoodSource = z.output<typeof FoodSource>;
export const FoodLocale = z.enum(['de', 'en']).meta({ id: 'FoodLocale' });
export const ServingUnit = z
  .enum(['piece', 'slice', 'portion', 'cup', 'glass', 'tablespoon', 'teaspoon', 'handful', 'package'])
  .meta({ id: 'ServingUnit', description: 'What one serving is; clients translate it' });
export type ServingUnit = z.output<typeof ServingUnit>;
export const FoodBasis = z
  .enum(['g', 'ml'])
  .meta({ id: 'FoodBasis', description: 'Nutrients are per 100 g, or per 100 ml for liquids' });
export type FoodBasis = z.output<typeof FoodBasis>;

/** An Open Food Facts barcode: EAN-8, UPC-A (12 digits), EAN-13 or GTIN-14. */
export const Barcode = z.string().regex(/^[0-9]{8,14}$/);
/**
 * Whether `input` is a GTIN barcode (EAN-8, UPC-A, EAN-13, GTIN-14) with a correct GS1 check digit. Like
 * `normaliseBarcode`, 9–11 digit codes count as UPC-A/EAN-13 with stripped leading zeros; leading zeros don't change
 * the check digit.
 */
export const isGtin = (input: string): boolean => {
  if (!/^[0-9]{8,14}$/.test(input)) return false;
  const digits = input.split('').map(Number).reverse();
  // From the right, the check digit has weight 1, then the weights alternate 3, 1, 3, …
  const sum = digits.reduce((total, digit, index) => total + digit * (index % 2 === 1 ? 3 : 1), 0);
  return sum % 10 === 0;
};
/** The barcode as OFF stores it: UPC-A and other 9–12 digit codes zero-padded to EAN-13. */
export const normaliseBarcode = (barcode: string) =>
  barcode.length >= 9 && barcode.length <= 12 ? barcode.padStart(13, '0') : barcode;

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
    /** Licence of the dataset's contents, if it differs from the database's (OFF: DbCL 1.0). */
    contentsLicence: z.string().nullable(),
    contentsLicenceUrl: z.url().nullable(),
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
    contentsLicence: null,
    contentsLicenceUrl: null,
  },
  off: {
    source: 'off',
    name: 'Open Food Facts',
    publisher: '© Open Food Facts contributors',
    licence: 'ODbL 1.0',
    licenceUrl: 'https://opendatacommons.org/licenses/odbl/1-0/',
    url: 'https://world.openfoodfacts.org',
    modified: true,
    contentsLicence: 'DbCL 1.0',
    contentsLicenceUrl: 'https://opendatacommons.org/licenses/dbcl/1-0/',
  },
};

const amount = z.number().nullable();
/** Per 100 g edible portion, or per 100 ml (`basis`). `null`: the dataset has no value (not the same as 0). */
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

/** A search hit: name in the requested locale (else the other one) and the main values per 100 g or ml. */
export const FoodSummary = z
  .object({
    source: FoodSource,
    ref: z.string(),
    /** Locale of `name`. */
    locale: FoodLocale,
    name: z.string(),
    /** The product's brand (Open Food Facts); null for generic foods. */
    brand: z.string().nullable(),
    imageUrl: z.url().optional().meta({ description: 'First-party thumbnail of the Open Food Facts front image.' }),
    designation: z.string().optional(),
    quantity: z.string().optional(),
    basis: FoodBasis,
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
    brand: z.string().nullable(),
    imageUrl: z.url().optional().meta({ description: 'First-party thumbnail of the Open Food Facts front image.' }),
    designation: z.string().optional(),
    /** Package size as printed ("500 g"), for products. */
    quantity: z.string().nullable(),
    /** The dataset's own note on the food, in its language. */
    note: z.string().nullable(),
    basis: FoodBasis,
    nutrients: FoodNutrients,
    servings: z.array(FoodServing),
    attribution: FoodAttribution,
  })
  .meta({ id: 'Food' });
export type Food = z.output<typeof Food>;

export const FoodSearchQuery = z.strictObject({
  q: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .meta({ description: 'Words of a food name, alias or brand, in German or English' }),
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
