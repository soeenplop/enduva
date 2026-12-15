import { sql } from 'drizzle-orm';
import { bigint, boolean, check, index, jsonb, numeric, primaryKey, real, text, timestamp } from 'drizzle-orm/pg-core';

import { catalog } from './app.js';

// Food catalog (task 3.1). The catalog is a collection of separately maintained datasets (docs/plan/02-architecture.md
// → Food data pipeline): each source keeps its own tables and licence, and search composes them at query time. No
// table is shared between sources, so a dataset can be replaced, exported or removed on its own.
//
// BLS 4.0 (Bundeslebensmittelschlüssel, Max Rubner-Institut, CC BY 4.0): `bls_*`, global, read-only for the runtime
// roles and written only by the importer (packages/db/scripts/import-bls.mjs). Row-level security and grants are
// hand-written SQL in db/migrations.
//
// Open Food Facts (ODbL 1.0 / DbCL 1.0, task 3.2): `off_*`, global, read-only for the runtime roles. Written only
// through `catalog.off_upsert_products` (db/migrations), which normalises OFF product JSON the same way for the
// API's barcode lookup cache and the DACH importer (packages/db/scripts/import-off.mjs). Only OFF-derived data lives
// here, so the ODbL offer of the adapted dataset is exactly these tables.

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const inList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

/** The catalog's datasets. A food is referenced as `(food_source, food_ref)`, never by a shared id. */
export const foodSources = ['bls', 'off'] as const;
export const foodLocales = ['de', 'en'] as const;
/** What one serving of a food is. Clients translate the unit; the grams are per food. */
export const servingUnits = [
  'piece',
  'slice',
  'portion',
  'cup',
  'glass',
  'tablespoon',
  'teaspoon',
  'handful',
  'package',
] as const;
/** BLS marks some values as traces or below a detection/quantification limit instead of giving a number. */
export const blsQualifiers = ['TR', '<LOD', '<LOQ', '<LOD or <LOQ'] as const;

/** One BLS food, keyed by its BLS code (a letter for the main food group, then six digits or letters). */
export const blsFoods = catalog.table(
  'bls_foods',
  {
    code: text('code').primaryKey(),
    /** The dataset's own note on the food ("Hinweis"), in German. */
    note: text('note'),
    importedAt: timestamptz('imported_at').notNull().defaultNow(),
  },
  (t) => [
    check('bls_foods_code_check', sql`${t.code} ~ '^[A-Z][0-9A-Z]{6}$'`),
    check('bls_foods_note_check', sql`length(${t.note}) <= 1000`),
  ],
);

/**
 * Nutrients per 100 g edible portion. `values` maps BLS component codes (e.g. `ENERCC`, `PROT625`) to numbers; a
 * missing value is absent, never 0. A trace or a value below a limit is 0 in `values` and named in `qualifiers`.
 */
export const blsNutrients = catalog.table(
  'bls_nutrients',
  {
    blsCode: text('bls_code')
      .primaryKey()
      .references(() => blsFoods.code, { onDelete: 'cascade' }),
    values: jsonb('values').$type<Record<string, number>>().notNull(),
    qualifiers: jsonb('qualifiers')
      .$type<Record<string, (typeof blsQualifiers)[number]>>()
      .notNull()
      .default(sql`'{}'`),
  },
  (t) => [
    check(
      'bls_nutrients_shape_check',
      sql`jsonb_typeof(${t.values}) = 'object' and jsonb_typeof(${t.qualifiers}) = 'object'`,
    ),
  ],
);

/**
 * Name and search aliases of a BLS food per locale. BLS ships German and English names; aliases are ours (e.g.
 * "Whole grain bread" for "Wholemeal bread"), added by the importer so common wordings find the food.
 */
export const blsTranslations = catalog.table(
  'bls_translations',
  {
    blsCode: text('bls_code')
      .notNull()
      .references(() => blsFoods.code, { onDelete: 'cascade' }),
    locale: text('locale', { enum: foodLocales }).notNull(),
    name: text('name').notNull(),
    aliases: text('aliases')
      .array()
      .notNull()
      .default(sql`'{}'`),
  },
  (t) => [
    primaryKey({ columns: [t.blsCode, t.locale] }),
    // Substring and similarity search (pg_trgm).
    index('bls_translations_name_trgm_idx').using('gin', sql`lower(name) extensions.gin_trgm_ops`),
    check('bls_translations_locale_check', sql`${t.locale} in (${inList(foodLocales)})`),
    check('bls_translations_name_check', sql`length(btrim(${t.name})) between 1 and 200 and length(${t.name}) <= 200`),
    check('bls_translations_aliases_check', sql`cardinality(${t.aliases}) <= 10`),
  ],
);

/** Typical servings of a BLS food. BLS has none; these are ours (packages/db/seed/bls/servings.json). */
export const blsServings = catalog.table(
  'bls_servings',
  {
    blsCode: text('bls_code')
      .notNull()
      .references(() => blsFoods.code, { onDelete: 'cascade' }),
    unit: text('unit', { enum: servingUnits }).notNull(),
    grams: numeric('grams', { precision: 7, scale: 2, mode: 'number' }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.blsCode, t.unit] }),
    check('bls_servings_unit_check', sql`${t.unit} in (${inList(servingUnits)})`),
    check('bls_servings_grams_check', sql`${t.grams} > 0 and ${t.grams} <= 5000`),
  ],
);

/** What an OFF product's nutrients are per: 100 g, or 100 ml for liquids. */
export const offBases = ['g', 'ml'] as const;

/** One Open Food Facts product, keyed by its barcode (EAN-8, UPC-A as EAN-13, EAN-13 or GTIN-14). */
export const offProducts = catalog.table(
  'off_products',
  {
    barcode: text('barcode').primaryKey(),
    /** The first brand OFF lists. */
    brand: text('brand'),
    /** Package size as printed ("500 g"). */
    quantity: text('quantity'),
    basis: text('basis', { enum: offBases }).notNull(),
    /** OFF's own completeness score (0–1); ranks fuller entries first. */
    completeness: real('completeness'),
    /** When the product was last written from OFF (lookup or import). */
    syncedAt: timestamptz('synced_at').notNull().defaultNow(),
    /** OFF's `last_modified_t` of the stored version; an older version never replaces it (stale delta or dump). */
    display: jsonb('display').$type<Record<string, string>>(),
    modifiedAt: timestamptz('modified_at'),
    /**
     * When the last full DACH import kept the product (import-off.mjs); null for products only cached by a barcode
     * lookup. A full import drops the products it no longer keeps from the subset, so it stays within its limit.
     */
    importedAt: timestamptz('imported_at'),
    /**
     * When a barcode lookup last fetched the product; null if only an import wrote it. A full import deletes the
     * products it no longer keeps only if no lookup fetched them, and otherwise just clears `imported_at`.
     */
    lookedUpAt: timestamptz('looked_up_at'),
  },
  (t) => [
    check('off_products_barcode_check', sql`${t.barcode} ~ '^[0-9]{8,14}$'`),
    check('off_products_brand_check', sql`length(${t.brand}) between 1 and 100`),
    check('off_products_quantity_check', sql`length(${t.quantity}) between 1 and 100`),
    check('off_products_basis_check', sql`${t.basis} in (${inList(offBases)})`),
    check('off_products_completeness_check', sql`${t.completeness} between 0 and 1`),
  ],
);

/**
 * Nutrients per 100 g or ml (`off_products.basis`), keyed by OFF nutrient names (`energy-kcal`, `proteins`, …). A
 * missing value is absent, never 0.
 */
export const offNutrients = catalog.table(
  'off_nutrients',
  {
    barcode: text('barcode')
      .primaryKey()
      .references(() => offProducts.barcode, { onDelete: 'cascade' }),
    values: jsonb('values').$type<Record<string, number>>().notNull(),
  },
  (t) => [check('off_nutrients_shape_check', sql`jsonb_typeof(${t.values}) = 'object'`)],
);

/**
 * Product name per locale. `search_key` is `catalog.food_search_key(name || ' ' || brand)`, so a brand word finds the
 * product too; it is indexed for substring and similarity search, as the dataset is large.
 */
export const offTranslations = catalog.table(
  'off_translations',
  {
    barcode: text('barcode')
      .notNull()
      .references(() => offProducts.barcode, { onDelete: 'cascade' }),
    locale: text('locale', { enum: foodLocales }).notNull(),
    name: text('name').notNull(),
    searchKey: text('search_key').notNull(),
    searchCompact: text('search_compact').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.barcode, t.locale] }),
    index('off_translations_search_key_trgm_idx').using('gin', sql`search_key extensions.gin_trgm_ops`),
    index('off_translations_search_compact_trgm_idx').using('gin', sql`search_compact extensions.gin_trgm_ops`),
    check('off_translations_locale_check', sql`${t.locale} in (${inList(foodLocales)})`),
    check('off_translations_name_check', sql`length(btrim(${t.name})) between 1 and 200 and length(${t.name}) <= 200`),
    check('off_translations_search_key_check', sql`length(${t.searchKey}) <= 400`),
  ],
);

/** Servings derived from OFF for a product (`portion` and/or `package`). */
export const offServings = catalog.table(
  'off_servings',
  {
    barcode: text('barcode')
      .notNull()
      .references(() => offProducts.barcode, { onDelete: 'cascade' }),
    unit: text('unit', { enum: servingUnits }).notNull(),
    grams: numeric('grams', { precision: 7, scale: 2, mode: 'number' }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.barcode, t.unit] }),
    check('off_servings_unit_check', sql`${t.unit} in (${inList(servingUnits)})`),
    check('off_servings_grams_check', sql`${t.grams} > 0 and ${t.grams} <= 5000`),
  ],
);

/**
 * The scheduled catalog sync's cursor (packages/db/scripts/sync-catalog.mjs): the end of the last OFF delta window it
 * applied and the UTC month of its last full reconciliation. One row.
 */
export const catalogSyncState = catalog.table(
  'sync_state',
  {
    singleton: boolean('singleton').primaryKey(),
    throughEpoch: bigint('through_epoch', { mode: 'number' }).notNull(),
    fullMonth: text('full_month').notNull(),
  },
  (t) => [check('sync_state_singleton_check', sql`${t.singleton}`)],
);
