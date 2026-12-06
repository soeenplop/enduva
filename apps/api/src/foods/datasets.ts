import type { Food, FoodNutrients, FoodSource, FoodSummary } from '@enduva/contracts';
import { FOOD_ATTRIBUTIONS } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { type SQL, sql } from 'drizzle-orm';

// The food catalog's datasets (task 3.1, docs/plan/02-architecture.md → Food data pipeline). Each dataset keeps its
// own tables; search composes them at query time: every dataset contributes a query of the same row shape, and the
// union is ranked as one list. Open Food Facts (3.2) and custom foods (3.3) add a dataset here, never a shared table.

/** A search term: the whole query (lowercase) and its words. */
export interface SearchTerm {
  readonly text: string;
  readonly words: readonly string[];
}

export interface FoodDataset {
  readonly source: FoodSource;
  /**
   * The dataset's hits as rows `(source, ref, locale, name, score, energy_kcal, protein, carbohydrate, fat)`. `score`
   * ranks across datasets: exact name or alias +4, prefix +2, first word +1, full-text match +1, trigram similarity
   * (0–1), name in the requested locale +0.25.
   */
  search(term: SearchTerm, locale: SQL): SQL;
  /** One food, or undefined if the dataset has no such ref. */
  find(tx: Transaction, ref: string, locale: SQL): Promise<Food | undefined>;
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
    const qWords = sql`array(select lower(extensions.unaccent(w)) from jsonb_array_elements_text(${JSON.stringify(words)}::jsonb) w)`;
    const containsAll = (column: SQL) => sql`(select bool_and(strpos(${column}, w) > 0) from unnest(${qWords}) w)`;
    return sql`select 'bls'::text as source, h.bls_code as ref, d.locale, d.name, h.score,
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
        from app.bls_translations t
        cross join lateral (
          select lower(extensions.unaccent(t.name)) as n,
                 to_tsvector(c.config, t.name) @@ websearch_to_tsquery(c.config, ${text}) as fts
          from (select case t.locale when 'de' then 'german'::regconfig else 'english'::regconfig end as config) c
        ) x
        where ${containsAll(sql`x.n`)}
           or exists (select from unnest(t.aliases) a where ${containsAll(sql`lower(a)`)})
           or x.fts
           or extensions.word_similarity(${q}, x.n) >= 0.6
        group by t.bls_code
      ) h
      join app.bls_nutrients n on n.bls_code = h.bls_code
      cross join lateral (
        select d.locale, d.name from app.bls_translations d where d.bls_code = h.bls_code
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
            'source', 'bls', 'ref', f.code, 'locale', d.locale, 'name', d.name, 'note', f.note,
            'nutrients', jsonb_build_object(${nutrients}),
            'servings', coalesce((select jsonb_agg(jsonb_build_object('unit', s.unit, 'grams', s.grams) order by s.grams)
                                  from app.bls_servings s where s.bls_code = f.code), '[]')) as row
          from app.bls_foods f
          join app.bls_nutrients n on n.bls_code = f.code
          cross join lateral (
            select d.locale, d.name from app.bls_translations d where d.bls_code = f.code
            order by d.locale = ${locale} desc limit 1
          ) d
          where f.code = ${ref}`,
    );
    const row = rows[0]?.row;
    return row && { ...row, attribution: FOOD_ATTRIBUTIONS.bls };
  },
};

export const FOOD_DATASETS: Readonly<Record<FoodSource, FoodDataset>> = { bls };

type SearchRow = {
  source: FoodSource;
  ref: string;
  locale: FoodSummary['locale'];
  name: string;
  energy_kcal: number | null;
  protein: number | null;
  carbohydrate: number | null;
  fat: number | null;
};

/** Searches every dataset and ranks the hits as one list. */
export async function searchFoods(tx: Transaction, term: SearchTerm, locale: SQL, limit: number) {
  const parts = Object.values(FOOD_DATASETS).map((dataset) => sql`(${dataset.search(term, locale)})`);
  const { rows } = await tx.execute<SearchRow>(
    sql`select * from (${sql.join(parts, sql` union all `)}) hit
        order by score desc, length(name), ref
        limit ${limit}`,
  );
  return rows.map((row): FoodSummary => ({
    source: row.source,
    ref: row.ref,
    locale: row.locale,
    name: row.name,
    energyKcal: row.energy_kcal,
    protein: row.protein,
    carbohydrate: row.carbohydrate,
    fat: row.fat,
  }));
}
