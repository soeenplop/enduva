// Catalog matching of recognised items (task 3.8b): each item the model names is looked up in the food catalog (BLS,
// Open Food Facts) and the user's custom foods, and its best candidates are stored with it, so the client can log a
// catalog food instead of the AI estimate. Where no food fits, the only candidate is the AI estimate itself.
//
// An item is searched by its search term, its name and their rewordings in the catalog's vocabulary (synonyms, split
// compounds such as "Hähnchenbrust" → "Hähnchen Brust"); only if fewer than 3 candidates fit, by their single words,
// whose hits rank after all others. The catalog's text score is lowered by how far a food's energy density is from the
// model's estimate (cooked vs. raw rice, crisps vs. fries); a candidate fits from `FIT` on.
import { AI_RECOGNITION_MAX_MATCHES, type AiRecognitionItem, type AiRecognitionMatch } from '@enduva/contracts';
import type { Database, Transaction } from '@enduva/db';
import { type SQL, sql } from 'drizzle-orm';

import {
  type ScoredFood,
  type SearchTerm,
  searchScoredFoods,
  searchScoredQuery,
  searchTermOf,
} from '../../foods/datasets.js';

/** A recognised item before matching. */
export type UnmatchedItem = Omit<AiRecognitionItem, 'matches'>;

/** The lowest adjusted score of a fitting candidate: more than a vague similarity. */
export const FIT = 0.5;
/**
 * Hits per search reranked by energy density: enough that a better density match below the text-score top few still
 * competes, bounded per search.
 */
const CANDIDATES = 50;
/** Score lost per unit of |ln| of the energy-density ratio, and at most. */
const ENERGY_WEIGHT = 0.6;
const MAX_ENERGY_PENALTY = 1.5;
/** kcal/100 g added to both sides of the ratio, so near-zero foods (coffee, lettuce) don't swing it. */
const ENERGY_SMOOTHING = 25;
/** Own custom foods rank before an equally named catalog food. */
const CUSTOM_BONUS = 0.5;

/**
 * Words the BLS says differently (general wording, not dishes), also as a word's ending ("Erdbeermarmelade" →
 * "Konfitüre").
 */
const WORDS: readonly (readonly [string, string])[] = [
  ['spaghetti', 'teigwaren'],
  ['nudeln', 'teigwaren'],
  ['pasta', 'teigwaren'],
  ['penne', 'teigwaren'],
  ['makkaroni', 'teigwaren'],
  ['tagliatelle', 'teigwaren'],
  ['brokkoli', 'broccoli'],
  ['marmelade', 'konfitüre'],
  ['semmel', 'brötchen'],
  ['schrippe', 'brötchen'],
  ['naturjoghurt', 'joghurt'],
];

/** BLS writes raw foods as "<animal or grain> <part>": "Hähnchen Brust", "Hafer Flocken". Longest first. */
const COMPOUND_HEADS = [
  'hähnchen',
  'schweine',
  'schwein',
  'rinder',
  'rind',
  'kalbs',
  'kalb',
  'puten',
  'pute',
  'lamm',
  'hafer',
  'weizen',
  'roggen',
  'dinkel',
  'reis',
];

const normalise = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ');

/** Rewordings of a query in the catalog's vocabulary, the query itself excluded. */
export function rewordings(query: string): string[] {
  const text = normalise(query);
  const synonym = text
    .split(' ')
    .map((word) => WORDS.find(([from]) => word.endsWith(from))?.[1] ?? word)
    .join(' ');
  const split = text
    .split(' ')
    .map((word) => {
      const head = COMPOUND_HEADS.find((h) => word.startsWith(h) && word.length >= h.length + 3);
      return head === undefined ? word : `${head} ${word.slice(head.length)}`;
    })
    .join(' ');
  return [...new Set([synonym, split])].filter((variant) => variant !== text);
}

/**
 * The searches for an item: its search term and name and their rewordings (tier 0), then their single words (tier 1,
 * only if tier 0 doesn't fill the candidates).
 */
export function searchesOf(item: Pick<UnmatchedItem, 'name' | 'searchTerm'>): { query: string; tier: 0 | 1 }[] {
  const primary = [...new Set([normalise(item.searchTerm), normalise(item.name)])].filter((q) => q !== '');
  const phrases = [...primary, ...primary.flatMap(rewordings)];
  const words = phrases.flatMap((q) => (q.includes(' ') ? q.split(' ') : [])).filter((word) => word.length >= 4);
  const seen = new Set<string>();
  const searches: { query: string; tier: 0 | 1 }[] = [];
  for (const [queries, tier] of [
    [phrases, 0],
    [words, 1],
  ] as const) {
    for (const query of queries) {
      if (seen.has(query)) continue;
      seen.add(query);
      searches.push({ query, tier });
    }
  }
  return searches;
}

/** The model's energy estimate per 100 g, if it gave one. */
const estimatedDensity = (item: UnmatchedItem) =>
  item.nutrients.energyKcal === null ? null : (item.nutrients.energyKcal / item.grams) * 100;

/** Score lost for a food whose energy density is far from the estimate; none without both values. */
export function energyPenalty(foodKcal: number | null, estimatedKcal: number | null): number {
  if (foodKcal === null || estimatedKcal === null) return 0;
  const ratio = (foodKcal + ENERGY_SMOOTHING) / (estimatedKcal + ENERGY_SMOOTHING);
  return Math.min(Math.abs(Math.log(ratio)) * ENERGY_WEIGHT, MAX_ENERGY_PENALTY);
}

/** The user's custom foods as a search part of the catalog's row shape (`FoodDataset.search`). Own, live rows only. */
function customFoodsSearch({ text, words }: SearchTerm, locale: SQL): SQL {
  const q = sql`lower(extensions.unaccent(${text}::text))`;
  const qWords = sql`array(select lower(extensions.unaccent(w)) from jsonb_array_elements_text(${JSON.stringify(words)}::jsonb) w)`;
  const number = (field: string) => sql`(c.nutrients->>${field})::float8`;
  return sql`select 'custom'::text as source, c.id::text as ref, ${locale}::text as locale, c.name, c.brand, c.basis,
      case when k.n = ${q} then 4 when starts_with(k.n, ${q}) then 2 else 0 end
        + case when (select bool_and(strpos(k.nb, w) > 0) from unnest(${qWords}) w) then 1 else 0 end
        + extensions.similarity(${q}, k.nb) + ${CUSTOM_BONUS} as score,
      ${number('energyKcal')} as energy_kcal, ${number('protein')} as protein,
      ${number('carbohydrate')} as carbohydrate, ${number('fat')} as fat
    from app.custom_foods c
    cross join lateral (
      select lower(extensions.unaccent(c.name)) as n,
        lower(extensions.unaccent(c.name || coalesce(' ' || c.brand, ''))) as nb
    ) k
    where c.user_id = app.current_user_id() and c.deleted_at is null
      and ((select bool_and(strpos(k.nb, w) > 0) from unnest(${qWords}) w)
        or extensions.word_similarity(${q}, k.nb) >= 0.6)`;
}

const keyOf = (food: Pick<ScoredFood, 'source' | 'ref'>) => `${food.source}:${food.ref}`;

const asMatch = (food: ScoredFood): AiRecognitionMatch => ({
  source: food.source,
  ref: food.ref,
  name: food.name,
  brand: food.brand,
  basis: food.basis,
  energyKcal: food.energyKcal,
  protein: food.protein,
  carbohydrate: food.carbohydrate,
  fat: food.fat,
});

/** The fallback candidate: the item's own estimate, per 100 g. */
export function aiEstimate(item: UnmatchedItem): AiRecognitionMatch {
  const per100 = (value: number | null) => (value === null ? null : Math.round((value / item.grams) * 1000) / 10);
  return {
    source: 'ai_estimate',
    ref: null,
    name: item.name,
    brand: null,
    basis: 'g',
    energyKcal: per100(item.nutrients.energyKcal),
    protein: per100(item.nutrients.protein),
    carbohydrate: per100(item.nutrients.carbohydrate),
    fat: per100(item.nutrients.fat),
  };
}

export async function matchingFoods(tx: Transaction, term: SearchTerm, locale: SQL, catalog: Database | undefined) {
  const custom = customFoodsSearch(term, locale);
  if (catalog === undefined) return searchScoredFoods(tx, term, locale, CANDIDATES, [custom]);

  const [shared, personal] = await Promise.all([
    searchScoredFoods(catalog, term, locale, CANDIDATES),
    searchScoredQuery(tx, [custom], CANDIDATES),
  ]);
  return [...shared, ...personal]
    .sort(
      (a, b) =>
        b.score - a.score ||
        // PostgreSQL length(text) counts Unicode code points.
        Array.from(a.name).length - Array.from(b.name).length ||
        (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0),
    )
    .slice(0, CANDIDATES);
}

/** The best fitting candidates of one item, at most 3; the AI estimate alone if none fits. */
export async function matchItem(
  tx: Transaction,
  item: UnmatchedItem,
  locale: 'de' | 'en',
  catalog?: Database,
): Promise<AiRecognitionMatch[]> {
  const density = estimatedDensity(item);
  const found = new Map<string, ScoredFood & { tier: 0 | 1 }>();
  const localeSql = sql`${locale}::text`;
  const fitting = () => [...found.values()].filter((food) => food.score >= FIT);
  for (const { query, tier } of searchesOf(item)) {
    if (tier === 1 && fitting().length >= AI_RECOGNITION_MAX_MATCHES) break;
    const term = searchTermOf(query);
    const foods = await matchingFoods(tx, term, localeSql, catalog);
    for (const food of foods) {
      const score = food.score - energyPenalty(food.energyKcal, density);
      const known = found.get(keyOf(food));
      if (known === undefined || known.tier > tier || (known.tier === tier && known.score < score))
        found.set(keyOf(food), { ...food, score, tier });
    }
  }
  const best = fitting()
    .sort(
      (a, b) =>
        a.tier - b.tier || b.score - a.score || a.name.length - b.name.length || keyOf(a).localeCompare(keyOf(b)),
    )
    .slice(0, AI_RECOGNITION_MAX_MATCHES);
  return best.length > 0 ? best.map(asMatch) : [aiEstimate(item)];
}

/** Every item with its candidates. Runs in the transaction user's context (their custom foods). */
export async function matchItems(
  tx: Transaction,
  items: readonly UnmatchedItem[],
  locale: 'de' | 'en',
  catalog?: Database,
): Promise<AiRecognitionItem[]> {
  const matched: AiRecognitionItem[] = [];
  for (const item of items) matched.push({ ...item, matches: await matchItem(tx, item, locale, catalog) });
  return matched;
}
