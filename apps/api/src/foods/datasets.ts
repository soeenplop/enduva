import type { Food, FoodNutrients, FoodSource, FoodSummary } from '@enduva/contracts';
import { FOOD_ATTRIBUTIONS } from '@enduva/contracts';
import type { Database } from '@enduva/db';
import { type SQL, sql } from 'drizzle-orm';
import { presentation } from './presentation.js';

// The food catalog's datasets (task 3.1, docs/plan/02-architecture.md → Food data pipeline). Each dataset keeps its
// own tables; search composes them at query time: every dataset contributes a query of the same row shape, and the
// union is ranked as one list. Custom foods (3.3) add a dataset here, never a shared table.

/** A search term: the whole query (lowercase) and its words. */
export interface SearchTerm {
  readonly text: string;
  readonly words: readonly string[];
  readonly preferences?: { country: string; retailers: string[] };
}

type CatalogQuery = Pick<Database, 'execute'>;

const MAX_WORDS = 8;

/** The search term of a query: lowercase, single spaces, at most 8 distinct words. */
export function searchTermOf(query: string): SearchTerm {
  const text = query.trim().toLowerCase().replace(/\s+/g, ' ');
  return { text, words: [...new Set(text.split(' '))].slice(0, MAX_WORDS) };
}

export interface FoodDataset {
  readonly source: FoodSource;
  /**
   * The dataset's hits as rows `(source, ref, locale, name, brand, basis, score, energy_kcal, protein, carbohydrate,
   * fat)`. `score` ranks across datasets: exact name or alias +4, prefix +2, first word +1, full-text match +1, trigram
   * similarity (0–1), name in the requested locale +0.25. A dataset may add its own source quality to it.
   */
  search(term: SearchTerm, locale: SQL): SQL;
  /** One food, or undefined if the dataset has no such ref. */
  find(tx: CatalogQuery, ref: string, locale: SQL): Promise<Food | undefined>;
}

/** BLS component codes of the shared nutrient fields. */
const BLS_NUTRIENTS: Readonly<Record<keyof FoodNutrients, string>> = {
  energyKcal: 'ENERCC',
  energyKj: 'ENERCJ',
  protein: 'PROT625',
  fat: 'FAT',
  saturatedFat: 'FASAT',
  carbohydrate: 'CHO',
  sugar: 'SUGAR',
  fibre: 'FIBT',
  salt: 'NACL',
  water: 'WATER',
  alcohol: 'ALC',
};
const blsValue = (column: SQL, field: keyof FoodNutrients) => sql`(${column}->>${BLS_NUTRIENTS[field]})::float8`;

/** BLS 4.0 (Max Rubner-Institut, CC BY 4.0): names in de and en, our aliases, nutrients per 100 g. */
const bls: FoodDataset = {
  source: 'bls',
  search({ text, words }, locale) {
    // A translation matches if it contains every word (accents ignored), by full text (stemmed in its language), or
    // by similarity (typos). Every locale counts: a German word finds the food in an English list too.
    const q = sql`lower(extensions.unaccent(${text}::text))`;
    const nameMatches = containsEveryWord(words, sql`x.n`, sql`catalog.food_search_compact(t.name)`);
    const aliasMatches = containsEveryWord(words, sql`catalog.food_search_key(a)`, sql`catalog.food_search_compact(a)`);
    return sql`select 'bls'::text as source, h.bls_code as ref, d.locale, d.name, null::text as brand,
        'g'::text as basis, h.score,
        ${blsValue(sql`n.values`, 'energyKcal')} as energy_kcal, ${blsValue(sql`n.values`, 'protein')} as protein,
        ${blsValue(sql`n.values`, 'carbohydrate')} as carbohydrate, ${blsValue(sql`n.values`, 'fat')} as fat
      from (
        select t.bls_code, max(
            case when x.n = ${q} then 4 when starts_with(x.n, ${q}) then 2 else 0 end
          + case when split_part(x.n, ' ', 1) = ${q} then 1 else 0 end
          + coalesce((select max(case when lower(a) = ${q} then 4 when starts_with(lower(a), ${q}) then 2 else 0 end)
                      from unnest(t.aliases) a), 0)
          + case when x.fts then 1 else 0 end
          + extensions.similarity(${q}, x.n)
          + case when t.locale = ${locale} then 0.25 else 0 end) as score
        from catalog.bls_translations t
        cross join lateral (
          select lower(extensions.unaccent(t.name)) as n,
                 to_tsvector(c.config, t.name) @@ websearch_to_tsquery(c.config, ${text}) as fts
          from (select case t.locale when 'de' then 'german'::regconfig else 'english'::regconfig end as config) c
        ) x
        where ${nameMatches}
           or exists (select from unnest(t.aliases) a where ${aliasMatches})
           or x.fts
           or extensions.word_similarity(${q}, x.n) >= 0.6
        group by t.bls_code
      ) h
      join catalog.bls_nutrients n on n.bls_code = h.bls_code
      cross join lateral (
        select d.locale, d.name from catalog.bls_translations d where d.bls_code = h.bls_code
        order by d.locale = ${locale} desc limit 1
      ) d`;
  },
  async find(tx, ref, locale) {
    const nutrients = sql.join(
      Object.keys(BLS_NUTRIENTS).map(
        (field) => sql`${field}::text, ${blsValue(sql`n.values`, field as keyof FoodNutrients)}`,
      ),
      sql`, `,
    );
    const { rows } = await tx.execute<{ row: Omit<Food, 'attribution'> }>(
      sql`select jsonb_build_object(
            'source', 'bls', 'ref', f.code, 'locale', d.locale, 'name', d.name, 'brand', null, 'quantity', null,
            'note', f.note, 'basis', 'g',
            'nutrients', jsonb_build_object(${nutrients}),
            'servings', coalesce((select jsonb_agg(jsonb_build_object('unit', s.unit, 'grams', s.grams) order by s.grams)
                                  from catalog.bls_servings s where s.bls_code = f.code), '[]')) as row
          from catalog.bls_foods f
          join catalog.bls_nutrients n on n.bls_code = f.code
          cross join lateral (
            select d.locale, d.name from catalog.bls_translations d where d.bls_code = f.code
            order by d.locale = ${locale} desc limit 1
          ) d
          where f.code = ${ref}`,
    );
    const row = rows[0]?.row;
    return row && { ...row, attribution: FOOD_ATTRIBUTIONS.bls };
  },
};

/** OFF nutrient names of the shared nutrient fields; OFF has no water. Values are per 100 g or ml (`basis`). */
const OFF_NUTRIENTS: Readonly<Record<keyof FoodNutrients, string | null>> = {
  energyKcal: 'energy-kcal',
  energyKj: 'energy-kj',
  protein: 'proteins',
  fat: 'fat',
  saturatedFat: 'saturated-fat',
  carbohydrate: 'carbohydrates',
  sugar: 'sugars',
  fibre: 'fiber',
  salt: 'salt',
  water: null,
  alcohol: 'alcohol',
};
const offValue = (column: SQL, field: keyof FoodNutrients) => {
  const name = OFF_NUTRIENTS[field];
  return name === null ? sql`null::float8` : sql`(${column}->>${name})::float8`;
};
/** Escapes `%`, `_` and `\` for a LIKE pattern. */
const likeText = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Compact matching is reserved for longer tokens so short words cannot match across a boundary. */
function containsEveryWord(words: readonly string[], key: SQL, compactKey: SQL): SQL {
  return sql.join(
    words.map((word) => {
      const compactWord = sql`catalog.food_search_compact(${word}::text)`;
      return sql`(${key} like '%' || catalog.food_search_key(${likeText(word)}::text) || '%'
        or (length(${compactWord}) >= 5 and ${compactKey} like '%' || ${compactWord} || '%'))`;
    }),
    sql` and `,
  );
}

/** OFF products considered before ranking: enough for any page, bounded for broad words in a large dataset. */
const OFF_CANDIDATES = 200;

/** An OFF product and when it was last written from Open Food Facts (the barcode lookup refreshes stale ones). */
export async function findOffProduct(
  tx: CatalogQuery,
  barcode: string,
  locale: SQL,
): Promise<{ food: Food; syncedAt: Date } | undefined> {
  const nutrients = sql.join(
    Object.keys(OFF_NUTRIENTS).map(
      (field) => sql`${field}::text, ${offValue(sql`n.values`, field as keyof FoodNutrients)}`,
    ),
    sql`, `,
  );
  const { rows } = await tx.execute<{
    row: Omit<Food, 'attribution'>;
    synced_at: string;
    display: Record<string, string> | null;
  }>(
    sql`select jsonb_build_object(
          'source', 'off', 'ref', p.barcode, 'locale', d.locale, 'name', d.name, 'brand', p.brand,
          'quantity', p.quantity, 'note', null, 'basis', p.basis,
          'nutrients', jsonb_build_object(${nutrients}),
          'servings', coalesce((select jsonb_agg(jsonb_build_object('unit', s.unit, 'grams', s.grams) order by s.grams, s.unit = 'portion' desc, s.unit)
                                from catalog.off_servings s where s.barcode = p.barcode), '[]')) as row,
          p.synced_at, to_jsonb(p)->'display' as display
        from catalog.off_products p
        join catalog.off_nutrients n on n.barcode = p.barcode
        cross join lateral (
          select d.locale, d.name from catalog.off_translations d where d.barcode = p.barcode
          order by d.locale = ${locale} desc limit 1
        ) d
        where p.barcode = ${barcode}`,
  );
  const row = rows[0];
  return (
    row && {
      food: {
        ...row.row,
        ...presentation(barcode, row.row.locale, row.row.name, row.display),
        attribution: FOOD_ATTRIBUTIONS.off,
      },
      syncedAt: new Date(row.synced_at),
    }
  );
}

/**
 * Open Food Facts (ODbL): branded products by barcode, names in de/en, nutrients per 100 g or ml. Large, so it matches
 * through the trigram index on `search_key` (name and brand, lowercase, unaccented): every word as a substring, or the
 * whole query by word similarity. Ranked like BLS on the name, but 0.5 lower, so a generic BLS food comes before the
 * branded products of the same name, and fuller entries (OFF completeness) first among products.
 */
const off: FoodDataset = {
  source: 'off',
  search({ text, words, preferences }, locale) {
    const market = preferences?.country;
    const filter = market && market !== 'DACH' ? sql`where p.display ->> ${'market_' + market}::text = '1'` : sql``;
    const stores =
      preferences?.retailers.map((name) =>
        name
          .toLowerCase()
          .replace(/[^\p{L}\p{N}]/gu, '')
          .replace(/^aldi(nord|süd|sued|sud)$/, 'aldi'),
      ) ?? [];
    const boost = stores.length
      ? sql`case ${sql.join(
          stores.map(
            (name, i) => sql`when p.display ->> ${'store_' + name}::text = '1' then ${(8 - i) * 0.04}::float8`,
          ),
          sql` `,
        )} else 0 end`
      : sql`0`;
    const q = sql`catalog.food_search_key(${text}::text)`;
    const containsAll = containsEveryWord(words, sql`t.search_key`, sql`t.search_compact`);
    // The candidates are cut off by the final score and tie-breaks (searchFoods()), completeness included.
    return sql`select 'off'::text as source, c.barcode as ref, c.locale, c.name, c.brand, c.basis, c.score,
        ${offValue(sql`n.values`, 'energyKcal')} as energy_kcal, ${offValue(sql`n.values`, 'protein')} as protein,
        ${offValue(sql`n.values`, 'carbohydrate')} as carbohydrate, ${offValue(sql`n.values`, 'fat')} as fat
      from (
        select h.barcode, d.locale, d.name, p.brand, p.basis,
          h.score - 0.5 + coalesce(p.completeness, 0) * 0.25 + ${boost} as score
        from (
          select t.barcode, max(
              case when x.n = ${q} then 4 when starts_with(x.n, ${q}) then 2 else 0 end
            + case when split_part(x.n, ' ', 1) = ${q} then 1 else 0 end
            + extensions.similarity(${q}, t.search_key)
            + case when t.locale = ${locale} then 0.25 else 0 end) as score
          from catalog.off_translations t
          cross join lateral (select catalog.food_search_key(t.name) as n) x
          where (${containsAll}) or ${q} operator(extensions.<%) t.search_key
          group by t.barcode
        ) h
        join catalog.off_products p on p.barcode = h.barcode
        cross join lateral (
          select d.locale, d.name from catalog.off_translations d where d.barcode = h.barcode
          order by d.locale = ${locale} desc limit 1
        ) d
        ${filter}
        order by score desc, length(d.name), h.barcode
        limit ${OFF_CANDIDATES}
      ) c
      join catalog.off_nutrients n on n.barcode = c.barcode`;
  },
  async find(tx, ref, locale) {
    return (await findOffProduct(tx, ref, locale))?.food;
  },
};

export const FOOD_DATASETS: Readonly<Record<FoodSource, FoodDataset>> = { bls, off };

type SearchRow = {
  source: FoodSource | 'custom';
  ref: string;
  locale: FoodSummary['locale'];
  name: string;
  brand: string | null;
  basis: FoodSummary['basis'];
  score: number;
  energy_kcal: number | null;
  protein: number | null;
  carbohydrate: number | null;
  fat: number | null;
};

/** A search hit with its rank score (see `FoodDataset.search`); `custom` only from an `extra` query. */
export type ScoredFood = Omit<FoodSummary, 'source'> & {
  readonly source: FoodSource | 'custom';
  readonly score: number;
};

/** Searches every dataset, and the `extra` queries of the same row shape, and ranks the hits as one list. */
async function searchRows(tx: CatalogQuery, queries: readonly SQL[], limit: number) {
  const parts = queries.map((query) => sql`(${query})`);
  const { rows } = await tx.execute<SearchRow>(
    sql`select * from (${sql.join(parts, sql` union all `)}) hit
        order by score desc, length(name), ref
        limit ${limit}`,
  );
  return rows;
}

const catalogSearches = (term: SearchTerm, locale: SQL) =>
  Object.values(FOOD_DATASETS).map((dataset) => dataset.search(term, locale));

const hitOf = (row: SearchRow) => ({
  source: row.source,
  ref: row.ref,
  locale: row.locale,
  name: row.name,
  brand: row.brand,
  basis: row.basis,
  energyKcal: row.energy_kcal,
  protein: row.protein,
  carbohydrate: row.carbohydrate,
  fat: row.fat,
});

/** Searches every dataset and ranks the hits as one list. */
export async function searchFoods(tx: CatalogQuery, term: SearchTerm, locale: SQL) {
  // Always enrich the same public candidates, before any personal data is read.
  const rows = await searchRows(tx, catalogSearches(term, locale), OFF_CANDIDATES);
  const codes = rows.filter((r) => r.source === 'off').map((r) => r.ref);
  const details = new Map<string, { quantity: string | null; display: Record<string, string> | null }>();
  if (codes.length) {
    const products = await tx.execute<{
      barcode: string;
      quantity: string | null;
      display: Record<string, string> | null;
    }>(
      sql`select p.barcode,p.quantity,to_jsonb(p)->'display' as display from catalog.off_products p where p.barcode in (${sql.join(
        codes.map((code) => sql`${code}`),
        sql`, `,
      )})`,
    );
    for (const product of products.rows) details.set(product.barcode, product);
  }
  const generic = rows.filter((row) => row.source === 'bls').map((row) => row.ref);
  const portions = new Map<string, { note: string | null; grams: number | null; unit: string | null }>();
  if (generic.length) {
    const foods = await tx.execute<{ code: string; note: string | null; grams: number | null; unit: string | null }>(
      sql`select f.code,f.note,s.grams::float8 as grams,s.unit from catalog.bls_foods f
          left join lateral (select grams,unit from catalog.bls_servings where bls_code=f.code
            order by unit='portion' desc, grams desc, unit limit 1) s on true
          where f.code in (${sql.join(
            generic.map((code) => sql`${code}`),
            sql`, `,
          )})`,
    );
    for (const food of foods.rows) portions.set(food.code, food);
  }
  // Without `extra` queries every hit is from a catalog dataset.
  return rows.map((row): FoodSummary & { score: number } => {
    const detail = details.get(row.ref);
    const portion = portions.get(row.ref);
    const units: Record<string, string> =
      row.locale === 'de'
        ? { piece: 'Stück', slice: 'Scheibe', portion: 'Portion' }
        : { piece: 'piece', slice: 'slice', portion: 'portion' };
    const unit = portion?.unit && units[portion.unit];
    return {
      ...hitOf(row),
      score: Number(row.score),
      source: row.source as FoodSource,
      ...(portion?.note ? { designation: portion.note } : {}),
      ...(unit && portion?.grams ? { quantity: `1 ${unit} · ${portion.grams} g` } : {}),
      ...(detail?.quantity ? { quantity: detail.quantity } : {}),
      ...presentation(row.ref, row.locale, row.name, detail?.display ?? null),
    };
  });
}

/**
 * `searchFoods` with the scores, for callers that rank further, and `extra` queries of the same row shape (the AI
 * catalog matching, task 3.8b, adds the user's custom foods).
 */
export async function searchScoredFoods(
  tx: CatalogQuery,
  term: SearchTerm,
  locale: SQL,
  limit: number,
  extra: readonly SQL[] = [],
): Promise<ScoredFood[]> {
  return searchScoredQuery(tx, [...catalogSearches(term, locale), ...extra], limit);
}

/** Ranks query rows in the same shape as the catalog datasets. */
export async function searchScoredQuery(
  tx: CatalogQuery,
  queries: readonly SQL[],
  limit: number,
): Promise<ScoredFood[]> {
  const rows = await searchRows(tx, queries, limit);
  return rows.map((row) => ({ ...hitOf(row), score: Number(row.score) }));
}
