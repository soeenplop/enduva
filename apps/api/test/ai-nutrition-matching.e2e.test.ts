// Catalog matching of recognised items (task 3.8b) against the LOCAL Supabase stack. The acceptance check: for 30
// meals (test/fixtures/ai/nutrition-matching-meals.json: items in the shape of nutrition-recognition@1 answers, no live
// model call), a correct catalog food is among an item's top 3 for at least 80 % of the items the catalog has; an item
// it doesn't have (Injera) must get the AI estimate alone, reported and checked separately. The catalog is a fixed BLS
// subset (test/fixtures/nutrition/bls-matching.json: every food whose name contains a word of a search term or that is
// a correct match, plus every 10th food as noise), the OFF seed and two custom foods of the user. It is written over
// the seeded BLS foods inside a transaction that is rolled back, so matching runs with the migration role and the
// user's claims; the worker role's grants are covered by the recognition e2e test.
import { createDatabase, type Database, type Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { matchItems } from '../src/ai/nutrition/matching.js';
import { recognitionItems } from '../src/ai/nutrition/recognition.js';
import { ModelItem } from '../src/ai/prompts/nutrition-recognition.js';
import { deleteUser, localAuth, newUser, type Session } from './local-supabase.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: catalog matching e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const TARGET_RATE = 0.8;

interface FixtureItem extends ModelItem {
  /**
   * Correct matches: `bls:<regex on the German name>`, `off:<barcode>` or `custom:<name>`; or only `estimate`: the
   * catalog has no such food, so the AI estimate must be the single candidate.
   */
  readonly accept: readonly string[];
}
interface FixtureMeal {
  readonly locale: 'de' | 'en';
  readonly text: string;
  readonly items: readonly FixtureItem[];
}
const fixture = <T>(path: string): T => JSON.parse(readFileSync(new URL(`fixtures/${path}`, import.meta.url), 'utf8'));
const MEALS = fixture<{ meals: FixtureMeal[] }>('ai/nutrition-matching-meals.json').meals;
type BlsRow = [
  code: string,
  de: string,
  en: string,
  aliases: string[],
  kcal: number | null,
  ...rest: (number | null)[],
];
const BLS = fixture<{ foods: BlsRow[] }>('nutrition/bls-matching.json').foods;
const CUSTOM_FOODS = [
  { name: 'Omas Linsensuppe', kcal: 95, protein: 5, carbohydrate: 12, fat: 2.5 },
  { name: 'Proteinshake Schoko', kcal: 62, protein: 9, carbohydrate: 3.6, fat: 1 },
];

class Rollback extends Error {}

describe.skipIf(auth === undefined)('AI catalog matching (e2e, local Supabase)', () => {
  let admin: Database;
  let user: Session;
  let other: Session;

  beforeAll(async () => {
    if (auth === undefined) return;
    admin = createDatabase({ connectionString: ADMIN_URL, max: 1 });
    [user, other] = await Promise.all([newUser(auth), newUser(auth)]);
  });

  afterAll(async () => {
    await Promise.allSettled([user, other].filter(Boolean).map((session) => deleteUser(auth!, session.userId)));
    await admin?.$client.end();
  });

  const actAs = (tx: Transaction, userId: string, role: string) =>
    tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role })}, true)`);
  /** A synced row is written as its user (`app.sync_stamp`). */
  const insertCustomFood = async (
    tx: Transaction,
    userId: string,
    food: (typeof CUSTOM_FOODS)[number],
    deleted = false,
  ) => {
    await actAs(tx, userId, 'authenticated');
    await tx.execute(sql`insert into app.custom_foods (id, user_id, name, basis, nutrients, origin, deleted_at)
      values (gen_random_uuid(), ${userId}, ${food.name}, 'g',
        ${JSON.stringify({ energyKcal: food.kcal, protein: food.protein, carbohydrate: food.carbohydrate, fat: food.fat })}::jsonb,
        'manual', ${deleted ? sql`now()` : sql`null`})`);
  };

  /** `fn` for `user`, with the fixture catalog, in a transaction that is rolled back. */
  async function withFixtureCatalog<T>(
    fn: (tx: Transaction) => Promise<T>,
    setUp?: (tx: Transaction) => Promise<unknown>,
  ) {
    let result: T | undefined;
    await admin
      .transaction(async (tx) => {
        // Written over the seed's foods of the same code; the seed's other foods stay, as noise.
        await tx.execute(
          sql`delete from app.bls_foods where code in (select f->>0 from jsonb_array_elements(${JSON.stringify(BLS)}::jsonb) f)`,
        );
        await tx.execute(
          sql`insert into app.bls_foods (code) select f->>0 from jsonb_array_elements(${JSON.stringify(BLS)}::jsonb) f`,
        );
        await tx.execute(sql`insert into app.bls_nutrients (bls_code, values, qualifiers)
          select f->>0, jsonb_strip_nulls(jsonb_build_object('ENERCC', f->4, 'PROT625', f->5, 'CHO', f->6, 'FAT', f->7)), '{}'
          from jsonb_array_elements(${JSON.stringify(BLS)}::jsonb) f`);
        await tx.execute(sql`insert into app.bls_translations (bls_code, locale, name, aliases)
          select f->>0, 'de', f->>1, '{}' from jsonb_array_elements(${JSON.stringify(BLS)}::jsonb) f
          union all
          select f->>0, 'en', f->>2, array(select jsonb_array_elements_text(f->3))
          from jsonb_array_elements(${JSON.stringify(BLS)}::jsonb) f`);
        // The API creates a profile on a user's first request; this test makes none.
        await tx.execute(
          sql`insert into app.profiles (user_id) values (${user.userId}), (${other.userId}) on conflict do nothing`,
        );
        for (const food of CUSTOM_FOODS) await insertCustomFood(tx, user.userId, food);
        await setUp?.(tx);
        await actAs(tx, user.userId, 'enduva_worker');
        result = await fn(tx);
        throw new Rollback();
      })
      .catch((error: unknown) => {
        if (!(error instanceof Rollback)) throw error;
      });
    return result as T;
  }

  const BLS_NAMES = new Map(BLS.map(([code, de]) => [code, de]));
  /** A catalog candidate one of the rules accepts. */
  const correct = (accept: readonly string[], match: { source: string; ref: string | null; name: string }) =>
    accept.some((rule) => {
      const [kind, value = ''] = rule.split(/:(.*)/s);
      if (kind !== match.source) return false;
      if (kind === 'bls') return new RegExp(value).test(BLS_NAMES.get(match.ref!) ?? '');
      if (kind === 'off') return match.ref === value;
      return match.name === value;
    });

  it(`finds a correct catalog food among the top 3 for at least ${TARGET_RATE * 100} % of the items of 30 meals`, async () => {
    expect(MEALS).toHaveLength(30);
    const report = await withFixtureCatalog(async (tx) => {
      const lines: { fallback: boolean; hit: boolean; line: string }[] = [];
      for (const meal of MEALS) {
        const items = recognitionItems(meal.items.map((item) => ModelItem.parse(item)));
        const matched = await matchItems(tx, items, meal.locale);
        matched.forEach((item, index) => {
          const { accept } = meal.items[index]!;
          const fallback = accept.every((rule) => rule === 'estimate');
          // A catalog item counts only with a correct catalog food; a fallback item only with the AI estimate alone.
          const hit = fallback
            ? item.matches.length === 1 && item.matches[0]!.source === 'ai_estimate'
            : item.matches.some((match) => match.source !== 'ai_estimate' && correct(accept, match));
          const top = item.matches.map((match) => `${match.source}:${match.name}`).join(' | ');
          lines.push({ fallback, hit, line: `${hit ? 'ok  ' : 'MISS'} ${meal.text} › ${item.name}: ${top}` });
        });
      }
      return lines;
    });
    const catalog = report.filter(({ fallback }) => !fallback);
    const fallbacks = report.filter(({ fallback }) => fallback);
    const rate = catalog.filter(({ hit }) => hit).length / catalog.length;
    console.info(
      `[catalog matching] catalog top-3 match rate ${(rate * 100).toFixed(1)} % of ${catalog.length} items; ` +
        `AI estimate fallback ${fallbacks.filter(({ hit }) => hit).length} of ${fallbacks.length} items\n` +
        report.map(({ line }) => line).join('\n'),
    );
    expect(rate).toBeGreaterThanOrEqual(TARGET_RATE);
    expect(fallbacks.length).toBeGreaterThan(0);
    expect(fallbacks.every(({ hit }) => hit)).toBe(true);
  }, 60_000);

  it('matches only the user’s own live custom foods, and falls back to the AI estimate', async () => {
    const [shake] = recognitionItems([
      {
        name: 'Eiweißshake',
        searchTerm: 'Proteinshake',
        grams: 330,
        confidence: 'medium',
        nutrients: {
          energyKcal: 200,
          protein: 30,
          fat: 3,
          saturatedFat: null,
          carbohydrate: 12,
          sugar: null,
          fibre: null,
          salt: null,
          alcohol: 0,
        },
      },
    ]);
    const [own, foreign, gone] = await withFixtureCatalog(
      async (tx) => [
        await matchItems(tx, [shake!], 'de'),
        await matchItems(tx, [{ ...shake!, name: 'Vanilleshake', searchTerm: 'Fremder Vanilleshake' }], 'de'),
        await matchItems(tx, [{ ...shake!, name: 'Erdbeershake', searchTerm: 'Gelöschter Erdbeershake' }], 'de'),
      ],
      async (tx) => {
        await insertCustomFood(tx, other.userId, { ...CUSTOM_FOODS[1]!, name: 'Fremder Vanilleshake' });
        await insertCustomFood(tx, user.userId, { ...CUSTOM_FOODS[1]!, name: 'Gelöschter Erdbeershake' }, true);
      },
    );
    expect(own[0]!.matches[0]).toMatchObject({ source: 'custom', name: 'Proteinshake Schoko', energyKcal: 62 });
    for (const [item] of [foreign, gone]) {
      expect(item!.matches.map((match) => match.name)).not.toContain('Fremder Vanilleshake');
      expect(item!.matches.map((match) => match.name)).not.toContain('Gelöschter Erdbeershake');
    }
    // Nothing in the catalog is called anything like it: the AI estimate per 100 g is the only candidate.
    const [unknown] = await withFixtureCatalog((tx) =>
      matchItems(tx, [{ ...shake!, name: 'Xqzv', searchTerm: 'Xqzvwk' }], 'de'),
    );
    expect(unknown!.matches).toEqual([
      {
        source: 'ai_estimate',
        ref: null,
        name: 'Xqzv',
        brand: null,
        basis: 'g',
        energyKcal: 60.6,
        protein: 9.1,
        carbohydrate: 3.6,
        fat: 0.9,
      },
    ]);
  }, 30_000);
});
