// Open Food Facts dataset (task 3.2): readable by every runtime role, never written directly by them. The API writes it
// only through app.off_upsert_products(), which normalises OFF product JSON (missing nutrients stay missing).
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';

import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { readProducts, toSql } from '../../scripts/import-off.mjs';
import { type Database, type Transaction, withUserTx, withWorkerTx } from '../../src/index.js';
import {
  ACTORS,
  adminUrl,
  apiUrl,
  attempt,
  claimsFor,
  isBlocked,
  openDatabase,
  pgCode,
  rolledBack,
  ROUTES,
  USER_A,
  workerUrl,
} from './support.js';

/** Test-only barcodes: the `2` prefix is for in-store numbers, so no real product collides. */
const BARCODE = '2999000000017';
const CHOCOLATE = {
  code: BARCODE,
  lang: 'de',
  product_name: 'Alpenmilch  Schokolade',
  product_name_en: 'Alpine milk chocolate',
  brands: 'Testmarke, Konzern',
  quantity: '100 g',
  completeness: 0.8,
  serving_quantity: '16.7',
  nutriments: {
    'energy-kj_100g': 2224,
    fat_100g: '29,5',
    proteins_100g: 6.3,
    sugars_100g: -3,
    carbohydrates_100g: 'n/a',
    alcohol_100g: 0,
  },
};

type Executor = Pick<Transaction, 'execute'>;
let admin: Database;
/** Writes products; a string is passed as raw JSON (for numbers JavaScript cannot hold, such as 1e400). */
const upsert = (tx: Executor, products: unknown) =>
  tx.execute<{ n: number }>(
    sql`select app.off_upsert_products(${typeof products === 'string' ? products : JSON.stringify(products)}::jsonb) as n`,
  );
const stored = async (tx: Executor, barcode: string) =>
  (
    await tx.execute<{
      brand: string | null;
      quantity: string | null;
      basis: string;
      completeness: number | null;
      values: Record<string, number>;
      names: Record<string, string> | null;
      keys: string[];
      servings: string[];
    }>(
      sql`select p.brand, p.quantity, p.basis, p.completeness, n.values,
                 (select jsonb_object_agg(t.locale, t.name) from app.off_translations t where t.barcode = p.barcode) as names,
                 array(select t.search_key from app.off_translations t where t.barcode = p.barcode order by t.locale) as keys,
                 array(select s.unit || ' ' || s.grams from app.off_servings s where s.barcode = p.barcode) as servings
          from app.off_products p join app.off_nutrients n using (barcode) where p.barcode = ${barcode}`,
    )
  ).rows[0];

beforeAll(async () => {
  admin = openDatabase(adminUrl());
  await admin.execute(sql`delete from app.off_products where barcode like '2999%'`);
  await admin.execute(sql`select app.off_upsert_products(${JSON.stringify([CHOCOLATE])}::jsonb)`);
});
afterAll(async () => {
  await admin.execute(sql`delete from app.off_products where barcode like '2999%'`);
  await admin.$client.end();
});

describe('OFF normalisation (app.off_upsert_products)', () => {
  it('keeps valid values, drops invalid ones as missing and derives energy', async () => {
    expect(await stored(admin, BARCODE)).toEqual({
      brand: 'Testmarke',
      quantity: '100 g',
      basis: 'g',
      completeness: 0.8,
      // kcal from kJ; the negative sugar and the text carbohydrates are missing, not 0.
      values: { 'energy-kj': 2224, 'energy-kcal': 531.5, fat: 29.5, proteins: 6.3, alcohol: 0 },
      names: { de: 'Alpenmilch Schokolade', en: 'Alpine milk chocolate' },
      keys: ['alpenmilch schokolade testmarke', 'alpine milk chocolate testmarke'],
      servings: ['portion 16.70'],
    });
  });

  it('pads UPC-A, detects volumes, converts alcohol and skips products without barcode or name', async () => {
    const result = await rolledBack(
      (fn) => admin.transaction(fn),
      async (tx) => {
        const { rows } = await upsert(tx, [
          { code: '299900000002', product_name: 'Testbier', quantity: '0,5 l', nutriments: { alcohol_100g: 5 } },
          { code: 'abc', product_name: 'No barcode' },
          { code: '2999000000031' },
          'not an object',
        ]);
        return { n: rows[0]?.n, beer: await stored(tx, '0299900000002') };
      },
    );
    expect(result).toEqual({
      n: 1,
      beer: {
        brand: null,
        quantity: '0,5 l',
        basis: 'ml',
        completeness: null,
        values: { alcohol: 3.95 },
        names: { en: 'Testbier' },
        keys: ['testbier'],
        servings: [],
      },
    });
  });

  it('skips unusable products without rolling back the valid ones in the batch', async () => {
    const result = await rolledBack(
      (fn) => admin.transaction(fn),
      async (tx) => {
        const batch = JSON.stringify([
          {
            code: '2999000000079',
            product_name: 'Haferdrink',
            quantity: '1 l',
            serving_quantity: 250,
            serving_quantity_unit: 'ml',
            nutriments: { 'energy-kcal_100g': 'HUGE', fat_100g: 1.5 },
          },
          { code: '2999000000086', product_name_de: '\t\n ', product_name_en: 'Oats', serving_quantity: 40 },
          { product_name: 'No code' },
          { code: null, product_name: 'Null code' },
          { code: '2999000000093', product_name: ' \t\n' },
        ]).replace('"HUGE"', '1e400');
        const { rows } = await upsert(tx, batch);
        return { n: rows[0]?.n, drink: await stored(tx, '2999000000079'), oats: await stored(tx, '2999000000086') };
      },
    );
    expect(result).toMatchObject({
      n: 2,
      // A volume serving has no known mass, so it is dropped; an out-of-range number is missing.
      drink: { basis: 'ml', values: { fat: 1.5 }, servings: [] },
      oats: { basis: 'g', names: { en: 'Oats' }, servings: ['portion 40.00'] },
    });
    expect(result.drink?.values).toEqual({ fat: 1.5 });
  });

  it('replaces a product on a second write, also its names and servings', async () => {
    const after = await rolledBack(
      (fn) => admin.transaction(fn),
      async (tx) => {
        await upsert(tx, [{ code: BARCODE, lang: 'de', product_name: 'Neue Schokolade', no_nutrition_data: 'on' }]);
        return stored(tx, BARCODE);
      },
    );
    expect(after).toMatchObject({ brand: null, values: {}, names: { de: 'Neue Schokolade' }, servings: [] });
  });

  it('refuses more than 1000 products or no array', async () => {
    const failure = (products: unknown) =>
      rolledBack(
        (fn) => admin.transaction(fn),
        async (tx) => {
          try {
            await upsert(tx, products);
            return 'ok';
          } catch (error) {
            return pgCode(error);
          }
        },
      );
    expect(await failure({ code: BARCODE })).toBe('22023');
    expect(await failure(Array.from({ length: 1001 }, () => ({})))).toBe('22023');
  });
});

describe('OFF dataset constraints', () => {
  const failure = (statement: SQL) =>
    rolledBack(
      (fn) => admin.transaction(fn),
      async (tx) => {
        try {
          await tx.execute(statement);
          return 'ok';
        } catch (error) {
          return pgCode(error);
        }
      },
    );

  it.each([
    ['a malformed barcode', sql`insert into app.off_products (barcode, basis) values ('12ab5678', 'g')`],
    ['an unknown basis', sql`update app.off_products set basis = 'kg' where barcode = ${BARCODE}`],
    ['a completeness above 1', sql`update app.off_products set completeness = 2 where barcode = ${BARCODE}`],
    ['a blank name', sql`update app.off_translations set name = ' ' where barcode = ${BARCODE}`],
    ['nutrients that are no object', sql`update app.off_nutrients set values = '[]' where barcode = ${BARCODE}`],
  ])('rejects %s', async (_, statement) => {
    expect(await failure(statement)).toBe('23514');
  });
});

describe.each(ROUTES)('OFF dataset via %s', (route) => {
  describe.each(ACTORS)('as $role', (actor) => {
    let db: Database;
    beforeAll(() => {
      db = openDatabase(actor.url(route));
    });
    afterAll(async () => {
      await db.$client.end();
    });

    it('is readable in full', async () => {
      const row = await actor.open(db, USER_A)(async (tx) => stored(tx, BARCODE));
      expect(row).toMatchObject({ brand: 'Testmarke', names: { de: 'Alpenmilch Schokolade' } });
    });

    const tryAsA = (statement: SQL) =>
      rolledBack(
        (fn) => actor.open(db, USER_A)(fn),
        async (tx) => attempt(async () => (await tx.execute(statement)).rowCount ?? 0),
      );

    it.each([
      ['add a product', sql`insert into app.off_products (barcode, basis) values ('2999000000048', 'g')`],
      ['change a product', sql`update app.off_products set brand = 'x' where barcode = ${BARCODE}`],
      ['delete a product', sql`delete from app.off_products where barcode = ${BARCODE}`],
      ['change nutrients', sql`update app.off_nutrients set values = '{}' where barcode = ${BARCODE}`],
      ['rename a product', sql`update app.off_translations set name = 'x' where barcode = ${BARCODE}`],
      ['delete a serving', sql`delete from app.off_servings where barcode = ${BARCODE}`],
    ])('cannot %s', async (_, statement) => {
      expect(isBlocked(await tryAsA(statement))).toBe(true);
    });
  });
});

describe('OFF writes by the runtime roles', () => {
  it('lets enduva_api cache a product through the function only', async () => {
    const api = openDatabase(apiUrl('direct'));
    try {
      const name = await rolledBack(
        (fn) => withUserTx(api, claimsFor(USER_A), fn),
        async (tx) => {
          await upsert(tx, [{ code: '2999000000055', lang: 'de', product_name: 'Käse' }]);
          return (await stored(tx, '2999000000055'))?.keys;
        },
      );
      expect(name).toEqual(['kase']);
    } finally {
      await api.$client.end();
    }
  });

  it('gives enduva_worker no way to write it', async () => {
    const worker = openDatabase(workerUrl('direct'));
    try {
      const result = await rolledBack(
        (fn) => withWorkerTx(worker, USER_A, fn),
        async (tx) =>
          attempt(async () => (await upsert(tx, [{ code: '2999000000062', product_name: 'x' }])).rowCount ?? 0),
      );
      expect(isBlocked(result)).toBe(true);
    } finally {
      await worker.$client.end();
    }
  });
});

describe('OFF importer', () => {
  it('is idempotent, and the local seed holds the fixture', async () => {
    const { products } = await readProducts(
      Readable.from(readFileSync(new URL('../fixtures/off/products.jsonl', import.meta.url), 'utf8')),
      { countries: ['germany'], limit: 100 },
    );
    const counts = await rolledBack(
      (fn) => admin.transaction(fn),
      async (tx) => {
        const count = async () =>
          (
            await tx.execute<{ products: number; names: number; nutella: string | null }>(
              sql`select (select count(*)::int from app.off_products where barcode not like '2999%') as products,
                         (select count(*)::int from app.off_translations where barcode not like '2999%') as names,
                         (select name from app.off_translations where barcode = '3017620422003' and locale = 'de') as nutella`,
            )
          ).rows[0];
        const seeded = await count();
        await tx.execute(sql.raw(toSql(products)));
        const once = await count();
        await tx.execute(sql.raw(toSql(products)));
        return { seeded, once, twice: await count() };
      },
    );
    const expected = { products: 12, names: 21, nutella: 'Nutella' };
    expect(counts).toEqual({ seeded: expected, once: expected, twice: expected });
  });
});
