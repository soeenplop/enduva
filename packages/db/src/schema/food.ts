import { sql } from 'drizzle-orm';
import { check, index, jsonb, numeric, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';

import { app } from './app.js';

// Food catalog (task 3.1). The catalog is a collection of separately maintained datasets (docs/plan/02-architecture.md
// → Food data pipeline): each source keeps its own tables and licence, and search composes them at query time. No
// table is shared between sources, so a dataset can be replaced, exported or removed on its own.
//
// BLS 4.0 (Bundeslebensmittelschlüssel, Max Rubner-Institut, CC BY 4.0): `bls_*`, global, read-only for the runtime
// roles and written only by the importer (packages/db/scripts/import-bls.mjs). Row-level security and grants are
// hand-written SQL in supabase/migrations.

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const inList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

/** The catalog's datasets. A food is referenced as `(food_source, food_ref)`, never by a shared id. */
export const foodSources = ['bls'] as const;
export const foodLocales = ['de', 'en'] as const;
/** What one serving of a food is. Clients translate the unit; the grams are per food. */
export const servingUnits = ['piece', 'slice', 'portion', 'cup', 'glass', 'tablespoon', 'teaspoon', 'handful'] as const;
/** BLS marks some values as traces or below a detection/quantification limit instead of giving a number. */
export const blsQualifiers = ['TR', '<LOD', '<LOQ', '<LOD or <LOQ'] as const;

/** One BLS food, keyed by its BLS code (a letter for the main food group, then six digits or letters). */
export const blsFoods = app.table(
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
export const blsNutrients = app.table(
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
export const blsTranslations = app.table(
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
export const blsServings = app.table(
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
