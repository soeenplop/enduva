// Open Food Facts dataset (task 3.2): readable by every runtime role, never written directly by them. The API writes it
// only through catalog.off_upsert_products(), which normalises OFF product JSON (missing nutrients stay missing).
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';

import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { pick, readProducts, toSql } from '../../scripts/import-off.mjs';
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
    sql`select catalog.off_upsert_products(${typeof products === 'string' ? products : JSON.stringify(products)}::jsonb) as n`,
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
                 (select jsonb_object_agg(t.locale, t.name) from catalog.off_translations t where t.barcode = p.barcode) as names,
                 array(select t.search_key from catalog.off_translations t where t.barcode = p.barcode order by t.locale) as keys,
                 array(select s.unit || ' ' || s.grams from catalog.off_servings s where s.barcode = p.barcode order by s.grams, s.unit) as servings
          from catalog.off_products p join catalog.off_nutrients n using (barcode) where p.barcode = ${barcode}`,
    )
  ).rows[0];

beforeAll(async () => {
  admin = openDatabase(adminUrl());
  await admin.execute(sql`delete from catalog.off_products where barcode like '2999%'`);
  await admin.execute(sql`select catalog.off_upsert_products(${JSON.stringify([CHOCOLATE])}::jsonb)`);
});
afterAll(async () => {
  await admin.execute(sql`delete from catalog.off_products where barcode like '2999%'`);
  await admin.$client.end();
});

describe('OFF normalisation (catalog.off_upsert_products)', () => {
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
      servings: ['portion 16.70', 'package 100.00'],
    });
  });

  it('pads UPC-A, reads a per-100 ml label, converts alcohol and skips products without barcode or name', async () => {
    const result = await rolledBack(
      (fn) => admin.transaction(fn),
      async (tx) => {
        const { rows } = await upsert(tx, [
          {
            code: '299900000002',
            product_name: 'Testbier',
            quantity: '0,5 l',
            nutrition_data_per: '100ml',
            nutriments: { alcohol_100g: 5 },
          },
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
        servings: ['package 500.00'],
      },
    });
  });

  it('stores the explicit aggregate basis for volume-packaged beverages', async () => {
    const products = ['100g', '100ml'].map(
      (per, i) =>
        pick(
          {
            code: String(2999000070100 + i),
            countries_tags: ['en:germany'],
            product_name: 'Ginger Beer',
            quantity: '500 ml',
            product_quantity_unit: 'ml',
            categories_tags: ['en:beverages'],
            nutrition: {
              aggregated_set: {
                per,
                preparation: 'as_sold',
                nutrients: {
                  'energy-kcal': { unit: 'kcal', value: 40 },
                  proteins: { unit: 'g', value: 0 },
                  fat: { unit: 'g', value: 0 },
                  carbohydrates: { unit: 'g', value: 10 },
                },
              },
            },
          },
          new Set(['en:germany']),
        )!.product,
    );
    const bases = await rolledBack(
      (fn) => admin.transaction(fn),
      async (tx) => {
        await tx.execute(sql.raw(toSql(products, { delta: true })));
        return Promise.all(products.map(async (p) => (await stored(tx, p.code))?.basis));
      },
    );
    expect(bases).toEqual(['g', 'ml']);
  });

  it('derives basis from nutrition_data_per and volume-packaged beverage tags, not volume alone', async () => {
    const result = await rolledBack(
      (fn) => admin.transaction(fn),
      async (tx) => {
        await upsert(
          tx,
          [
            // Ice cream: a 500 ml tub, labelled per 100 g (not a beverage).
            {
              code: '2999000000109',
              product_name: 'Testeis',
              quantity: '500 ml',
              product_quantity_unit: 'ml',
              nutrition_data_per: '100g',
              categories_tags: ['en:desserts', 'en:ice-creams'],
            },
            // Volume-packaged non-beverage without nutrition_data_per: per 100 g.
            { code: '2999000000116', product_name: 'Testsorbet', quantity: '1 l', product_quantity_unit: 'ml' },
            // Explicit per-100 ml label (even without beverage tag).
            { code: '2999000000123', product_name: 'Testsaft', quantity: '1 l', nutrition_data_per: ' 100ML ' },
            // Real legacy OFF beverage response (e.g. Coca-Cola Zero 5449000214799): nutrition_data_per is "100g",
            // yet the normalised *_100g values are per 100 ml.
            {
              code: '2999000000130',
              product_name: 'Testcola Zero',
              quantity: '330 mL',
              product_quantity_unit: 'ml',
              nutrition_data_per: '100g',
              categories_tags: ['en:beverages', 'en:diet-sodas'],
            },
            // Real legacy OFF cooking oil response (Rapso 9001466207911): nutrition_data_per is "100g" and
            // categories_tags has en:vegetable-oils (no en:beverages), while values (824 kcal, 92 g fat) are per 100 ml.
            {
              code: '2999000000154',
              product_name: 'Rapso Rapsöl',
              quantity: '750 ml',
              product_quantity_unit: 'ml',
              nutrition_data_per: '100g',
              categories_tags: [
                'en:plant-based-foods',
                'en:fats',
                'en:vegetable-fats',
                'en:vegetable-oils',
                'en:rapeseed-oils',
              ],
              nutriments: { 'energy-kcal_100g': 824, fat_100g: 92 },
            },
            // Powdered beverage mix sold by weight stays per 100 g even with en:beverages.
            {
              code: '2999000000147',
              product_name: 'Testkakaopulver',
              quantity: '500 g',
              product_quantity_unit: 'g',
              nutrition_data_per: '100g',
              categories_tags: ['en:beverages'],
            },
          ].map((product) => ({ nutriments: { fat_100g: 0 }, ...product })),
        );
        return Promise.all(
          ['2999000000109', '2999000000116', '2999000000123', '2999000000130', '2999000000154', '2999000000147'].map(
            (b) => stored(tx, b),
          ),
        );
      },
    );
    expect(result.map((r) => r?.basis)).toEqual(['g', 'g', 'ml', 'ml', 'ml', 'g']);
  });

  it('derives portion and package servings in the product basis and enforces unit matching and sanity bounds', async () => {
    const result = await rolledBack(
      (fn) => admin.transaction(fn),
      async (tx) => {
        await upsert(
          tx,
          [
            // Beverage (ml basis): 250 ml portion + 1 L package.
            {
              code: '2999000000208',
              product_name: 'Apfelschorle',
              quantity: '1 L',
              serving_quantity: 250,
              serving_quantity_unit: 'ml',
              nutrition_data_per: '100ml',
            },
            // Beverage with cl/dl/l conversions and comma decimals.
            {
              code: '2999000000215',
              product_name: 'Mineralwasser',
              quantity: '1,5 l',
              serving_quantity: '2,5',
              serving_quantity_unit: 'dl',
              nutrition_data_per: '100ml',
            },
            // Solid food (g basis): 30 g portion + 500 g package (kg conversion).
            {
              code: '2999000000222',
              product_name: 'Haferflocken',
              quantity: '0.5 kg',
              serving_quantity: 30,
              serving_quantity_unit: 'g',
            },
            // Ice cream (g basis) with volume-only quantity: NO package serving.
            {
              code: '2999000000239',
              product_name: 'High Protein Eis Volume Only',
              quantity: '500 ml',
              product_quantity: 500,
              product_quantity_unit: 'ml',
              nutrition_data_per: '100g',
              categories_tags: ['en:desserts', 'en:ice-creams'],
            },
            // Ice cream (g basis) with mixed "500 ml (290 g)" quantity: package uses the 290 g mass figure.
            {
              code: '2999000000246',
              product_name: 'High Protein Eis Mixed',
              quantity: '500 ml (290 g)',
              product_quantity: 500,
              product_quantity_unit: 'ml',
              nutrition_data_per: '100g',
              categories_tags: ['en:desserts', 'en:ice-creams'],
            },
            // Structured product_quantity with matching unit takes precedence over quantity text.
            {
              code: '2999000000253',
              product_name: 'Structured Weight',
              quantity: 'approx. bag',
              product_quantity: '0,4',
              product_quantity_unit: 'kg',
              serving_quantity: 0.05,
              serving_quantity_unit: 'kg',
            },
            // Mismatched units: ml portion on g basis and g portion on ml basis are both rejected.
            {
              code: '2999000000260',
              product_name: 'Mismatch Solid',
              quantity: '250 g',
              serving_quantity: 100,
              serving_quantity_unit: 'ml',
            },
            {
              code: '2999000000277',
              product_name: 'Mismatch Drink',
              quantity: '50 cl',
              serving_quantity: 100,
              serving_quantity_unit: 'g',
              nutrition_data_per: '100ml',
            },
            // Sanity bounds: 0, negative, > 5000, tiny (< 0.01), multipacks and ambiguous quantities are ignored.
            {
              code: '2999000000284',
              product_name: 'Out Of Bounds',
              quantity: '6 kg',
              serving_quantity: 5001,
              serving_quantity_unit: 'g',
            },
            {
              code: '2999000000291',
              product_name: 'Zero And Negative',
              quantity: '-500 g',
              serving_quantity: 0,
              serving_quantity_unit: 'g',
            },
            {
              code: '2999000000307',
              product_name: 'Ambiguous Multipack',
              quantity: '6 x 330 ml',
              serving_quantity: 0.004,
              serving_quantity_unit: 'ml',
              nutrition_data_per: '100ml',
            },
            {
              code: '2999000000314',
              product_name: 'Ambiguous Drained Weight',
              quantity: '400 g (240 g drained)',
              serving_quantity: -10,
              serving_quantity_unit: 'g',
            },
            // Ambiguous labels are rejected in both structured and free-text paths (e.g. OFF Units.pm fallbacks).
            {
              code: '2999000000321',
              product_name: 'Ambiguous En-Dash Range Text Only',
              quantity: '500–600 g',
            },
            {
              code: '2999000000338',
              product_name: 'Ambiguous En-Dash Range Structured',
              quantity: '500–600 g',
              product_quantity: 600,
              product_quantity_unit: 'g',
            },
            {
              code: '2999000000345',
              product_name: 'Ambiguous Parenthesized Multipack Text Only',
              quantity: '4 x (125 g)',
            },
            {
              code: '2999000000352',
              product_name: 'Ambiguous Parenthesized Multipack Structured',
              quantity: '4 x (125 g)',
              product_quantity: 125,
              product_quantity_unit: 'g',
            },
            {
              code: '2999000000369',
              product_name: 'Unnormalized Multipack Single Item Structured',
              quantity: '4 x 125 g',
              product_quantity: 125,
              product_quantity_unit: 'g',
            },
            {
              code: '2999000000376',
              product_name: 'Ambiguous Drained Weight Structured',
              quantity: '400 g (240 g drained)',
              product_quantity: 400,
              product_quantity_unit: 'g',
            },
            {
              code: '2999000000383',
              product_name: 'Ambiguous Fraction Structured',
              quantity: '1/2 l',
              product_quantity: 2,
              product_quantity_unit: 'l',
              nutrition_data_per: '100ml',
            },
            {
              code: '2999000000413',
              product_name: 'Ambiguous Trailing Multiplier Structured',
              quantity: '125 g × 4',
              product_quantity: 125,
              product_quantity_unit: 'g',
            },
            {
              code: '2999000000420',
              product_name: 'Ambiguous Prose Multipack Text Only',
              quantity: '4 Stück à 125 g',
            },
            {
              code: '2999000000437',
              product_name: 'Ambiguous Prose Multipack Structured',
              quantity: '4 Stück à 125 g',
              product_quantity: 125,
              product_quantity_unit: 'g',
            },
            {
              code: '2999000000444',
              product_name: 'Ambiguous Unicode Fraction Slash Text Only',
              quantity: '1\u20442 l',
              nutrition_data_per: '100ml',
            },
            {
              code: '2999000000451',
              product_name: 'Ambiguous Unicode Fraction Slash Structured',
              quantity: '1\u20442 l',
              product_quantity: 2,
              product_quantity_unit: 'l',
              nutrition_data_per: '100ml',
            },
            {
              code: '2999000000468',
              product_name: 'Ambiguous Nonbreaking Hyphen Range Text Only',
              quantity: '500\u2011600 g',
            },
            {
              code: '2999000000475',
              product_name: 'Ambiguous Nonbreaking Hyphen Range Structured',
              quantity: '500\u2011600 g',
              product_quantity: 600,
              product_quantity_unit: 'g',
            },
            // Full label is validated before the 100-character storage cap is applied.
            {
              code: '2999000000482',
              product_name: 'Ambiguous Over-100-Char Suffix Text Only',
              quantity: `125 g${' '.repeat(95)}× 4`,
            },
            {
              code: '2999000000499',
              product_name: 'Ambiguous Over-100-Char Prefix Structured',
              quantity: `${'a'.repeat(100)} 4 Stück à 125 g`,
              product_quantity: 125,
              product_quantity_unit: 'g',
            },
            // Estimated-quantity symbol ℮ (U+212E) is accepted like the e suffix.
            {
              code: '2999000000505',
              product_name: 'Estimated Symbol Suffix',
              quantity: '500 g \u212e',
              product_quantity: 500,
              product_quantity_unit: 'g',
            },
            // Valid normalized multipack totals from OFF (`product_quantity` matches N * item).
            {
              code: '2999000000390',
              product_name: 'Normalized Solid Multipack',
              quantity: '4 x 125 g',
              product_quantity: 500,
              product_quantity_unit: 'g',
              serving_quantity: 125,
              serving_quantity_unit: 'g',
            },
            {
              code: '2999000000406',
              product_name: 'Normalized Beverage Multipack',
              quantity: '6 x 330 ml',
              product_quantity: 1980,
              product_quantity_unit: 'ml',
              serving_quantity: 330,
              serving_quantity_unit: 'ml',
              nutrition_data_per: '100ml',
            },
          ].map((product) => ({ nutriments: { fat_100g: 0 }, ...product })),
        );
        return Promise.all(
          [
            '2999000000208',
            '2999000000215',
            '2999000000222',
            '2999000000239',
            '2999000000246',
            '2999000000253',
            '2999000000260',
            '2999000000277',
            '2999000000284',
            '2999000000291',
            '2999000000307',
            '2999000000314',
            '2999000000321',
            '2999000000338',
            '2999000000345',
            '2999000000352',
            '2999000000369',
            '2999000000376',
            '2999000000383',
            '2999000000413',
            '2999000000420',
            '2999000000437',
            '2999000000444',
            '2999000000451',
            '2999000000468',
            '2999000000475',
            '2999000000482',
            '2999000000499',
            '2999000000505',
            '2999000000390',
            '2999000000406',
          ].map(async (b) => ({
            barcode: b,
            basis: (await stored(tx, b))?.basis,
            servings: (await stored(tx, b))?.servings,
          })),
        );
      },
    );
    expect(result).toEqual([
      { barcode: '2999000000208', basis: 'ml', servings: ['portion 250.00', 'package 1000.00'] },
      { barcode: '2999000000215', basis: 'ml', servings: ['portion 250.00', 'package 1500.00'] },
      { barcode: '2999000000222', basis: 'g', servings: ['portion 30.00', 'package 500.00'] },
      { barcode: '2999000000239', basis: 'g', servings: [] },
      { barcode: '2999000000246', basis: 'g', servings: ['package 290.00'] },
      { barcode: '2999000000253', basis: 'g', servings: ['portion 50.00', 'package 400.00'] },
      { barcode: '2999000000260', basis: 'g', servings: ['package 250.00'] },
      { barcode: '2999000000277', basis: 'ml', servings: ['package 500.00'] },
      { barcode: '2999000000284', basis: 'g', servings: [] },
      { barcode: '2999000000291', basis: 'g', servings: [] },
      { barcode: '2999000000307', basis: 'ml', servings: [] },
      { barcode: '2999000000314', basis: 'g', servings: [] },
      { barcode: '2999000000321', basis: 'g', servings: [] },
      { barcode: '2999000000338', basis: 'g', servings: [] },
      { barcode: '2999000000345', basis: 'g', servings: [] },
      { barcode: '2999000000352', basis: 'g', servings: [] },
      { barcode: '2999000000369', basis: 'g', servings: [] },
      { barcode: '2999000000376', basis: 'g', servings: [] },
      { barcode: '2999000000383', basis: 'ml', servings: [] },
      { barcode: '2999000000413', basis: 'g', servings: [] },
      { barcode: '2999000000420', basis: 'g', servings: [] },
      { barcode: '2999000000437', basis: 'g', servings: [] },
      { barcode: '2999000000444', basis: 'ml', servings: [] },
      { barcode: '2999000000451', basis: 'ml', servings: [] },
      { barcode: '2999000000468', basis: 'g', servings: [] },
      { barcode: '2999000000475', basis: 'g', servings: [] },
      { barcode: '2999000000482', basis: 'g', servings: [] },
      { barcode: '2999000000499', basis: 'g', servings: [] },
      { barcode: '2999000000505', basis: 'g', servings: ['package 500.00'] },
      { barcode: '2999000000390', basis: 'g', servings: ['portion 125.00', 'package 500.00'] },
      { barcode: '2999000000406', basis: 'ml', servings: ['portion 330.00', 'package 1980.00'] },
    ]);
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
            nutrition_data_per: '100ml',
            nutriments: { 'energy-kcal_100g': 'HUGE', fat_100g: 1.5 },
          },
          {
            code: '2999000000086',
            product_name_de: '\t\n ',
            product_name_en: 'Oats',
            nutriments: { fat_100g: 0 },
            serving_quantity: 40,
          },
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
      // Liquid basis accepts ml portion and package servings; an out-of-range number is missing.
      drink: { basis: 'ml', values: { fat: 1.5 }, servings: ['portion 250.00', 'package 1000.00'] },
      oats: { basis: 'g', names: { en: 'Oats' }, servings: ['portion 40.00'] },
    });
    expect(result.drink?.values).toEqual({ fat: 1.5 });
  });

  it('rejects empty or invalid nutrients and preserves an existing useful product', async () => {
    const after = await rolledBack(
      (fn) => admin.transaction(fn),
      async (tx) => {
        const { rows } = await upsert(tx, [
          { code: BARCODE, product_name: 'Empty', no_nutrition_data: 'on', nutriments: { fat_100g: 3 } },
          { code: '2999000000109', product_name: 'Invalid', nutriments: { fat_100g: -1 } },
          { code: '2999000000116', product_name: 'Missing' },
        ]);
        expect(rows[0]?.n).toBe(0);
        return stored(tx, BARCODE);
      },
    );
    expect(after).toMatchObject({ brand: 'Testmarke', values: { proteins: 6.3 } });
  });

  it('never replaces a product with an older version of it', async () => {
    const names = await rolledBack(
      (fn) => admin.transaction(fn),
      async (tx) => {
        const write = async (name: string, modified?: number) => {
          await upsert(tx, [
            {
              code: '2999000000109',
              lang: 'de',
              product_name: name,
              nutriments: { fat_100g: 0 },
              last_modified_t: modified,
            },
          ]);
          return (await stored(tx, '2999000000109'))?.names?.de;
        };
        return [
          await write('v2', 2000000000),
          await write('undated'), // an unknown version never replaces a dated one ...
          await write('v1', 1900000000), // ... so the stored version still turns away an older one
          await write('v3', 2100000000),
        ];
      },
    );
    expect(names).toEqual(['v2', 'v2', 'v2', 'v3']);
  });

  it('stores tiny numbers as 0 instead of failing the batch', async () => {
    const result = await rolledBack(
      (fn) => admin.transaction(fn),
      async (tx) => {
        const batch = JSON.stringify([
          { code: '2999000000147', product_name: 'Tiny', completeness: 'SMALL', nutriments: { fat_100g: 'TINY' } },
        ])
          .replace('"SMALL"', '1e-50')
          .replace('"TINY"', '1e-400');
        const { rows } = await upsert(tx, batch);
        return { n: rows[0]?.n, tiny: await stored(tx, '2999000000147') };
      },
    );
    expect(result).toMatchObject({ n: 1, tiny: { completeness: 0, values: { fat: 0 } } });
  });

  describe('concurrent writes of one barcode', () => {
    const CONCURRENT = '2999000000154';
    let other: Database;
    beforeAll(() => {
      other = openDatabase(adminUrl());
    });
    afterAll(async () => {
      await admin.execute(sql`delete from catalog.off_products where barcode = ${CONCURRENT}`);
      await other.$client.end();
    });

    /** Runs `first` in an open transaction, starts `second` until it waits on a lock, then commits `first`. */
    async function race(first: string, second: string) {
      const [a, b] = [await admin.$client.connect(), await other.$client.connect()];
      try {
        await a.query('begin');
        await a.query(first);
        const pid = (await b.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]!.pid;
        const later = b.query(`begin; ${second}; commit`);
        let waited = false;
        const deadline = performance.now() + 10_000;
        while (performance.now() < deadline) {
          const { rows } = await a.query<{ waiting: boolean }>(
            `select wait_event_type = 'Lock' as waiting from pg_stat_activity where pid = ${pid}`,
          );
          if (rows[0]?.waiting) {
            waited = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        await a.query('commit');
        await later;
        expect(waited, 'the second connection must wait on a lock').toBe(true);
      } finally {
        a.release();
        b.release();
      }
    }
    const product = (name: string, modified: number) =>
      `'${JSON.stringify([{ code: CONCURRENT, lang: 'de', product_name: name, nutriments: { fat_100g: 0 }, last_modified_t: modified }])}'::jsonb`;

    it('checks the version against the committed product, not the one seen before the lock', async () => {
      await race(
        `select catalog.off_upsert_products(${product('newer', 2100000000)})`,
        `select catalog.off_import_products(${product('older', 1900000000)}, false)`,
      );
      expect((await stored(admin, CONCURRENT))?.names).toEqual({ de: 'newer' });
    });

    it('lets a delta not re-add a product deleted while it waits', async () => {
      await admin.$client.query(`select catalog.off_upsert_products(${product('stored', 2000000000)})`);
      await race(
        `delete from catalog.off_products where barcode = '${CONCURRENT}'`,
        `select catalog.off_import_products(${product('delta', 2200000000)}, true)`,
      );
      expect(await stored(admin, CONCURRENT)).toBeUndefined();
      const translations = await admin.execute(
        sql`select 1 from catalog.off_translations where barcode = ${CONCURRENT}`,
      );
      expect(translations.rows).toEqual([]);
    });
  });

  it('marks imported products, and a delta only replaces stored ones', async () => {
    const result = await rolledBack(
      (fn) => admin.transaction(fn),
      async (tx) => {
        const write = async (products: unknown[], delta: boolean) =>
          (
            await tx.execute<{ n: number }>(
              sql`select catalog.off_import_products(${JSON.stringify(products)}::jsonb, ${delta}) as n`,
            )
          ).rows[0]?.n;
        const imported = async () =>
          (
            await tx.execute<{ barcode: string }>(
              sql`select barcode from catalog.off_products where barcode like '2999%' and imported_at = now() order by 1`,
            )
          ).rows.map((row) => row.barcode);
        const full = await write(
          [{ code: '2999000000116', product_name: 'Imported', nutriments: { fat_100g: 0 } }],
          false,
        );
        const delta = await write(
          [
            { code: '2999000000116', product_name: 'Imported, newer', nutriments: { fat_100g: 0 } },
            { code: '2999000000123', product_name: 'Not imported', nutriments: { fat_100g: 0 } },
          ],
          true,
        );
        return {
          full,
          delta,
          imported: await imported(),
          name: (await stored(tx, '2999000000116'))?.names?.en,
          added: await stored(tx, '2999000000123'),
        };
      },
    );
    expect(result).toEqual({
      full: 1,
      delta: 1,
      imported: ['2999000000116'],
      name: 'Imported, newer',
      added: undefined,
    });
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
    ['a malformed barcode', sql`insert into catalog.off_products (barcode, basis) values ('12ab5678', 'g')`],
    ['an unknown basis', sql`update catalog.off_products set basis = 'kg' where barcode = ${BARCODE}`],
    ['a completeness above 1', sql`update catalog.off_products set completeness = 2 where barcode = ${BARCODE}`],
    ['a blank name', sql`update catalog.off_translations set name = ' ' where barcode = ${BARCODE}`],
    ['nutrients that are no object', sql`update catalog.off_nutrients set values = '[]' where barcode = ${BARCODE}`],
  ])('rejects %s', async (_, statement) => {
    expect(await failure(statement)).toBe('23514');
  });
});

describe('OFF dataset', () => {
  describe.each(ACTORS)('as $role', (actor) => {
    let db: Database;
    beforeAll(() => {
      db = openDatabase(actor.url());
    });
    afterAll(async () => {
      await db.$client.end();
    });

    if (actor.role === 'enduva_api') {
      it('is readable in full', async () => {
        const row = await actor.open(db, USER_A)(async (tx) => stored(tx, BARCODE));
        expect(row).toMatchObject({ brand: 'Testmarke', names: { de: 'Alpenmilch Schokolade' } });
      });
    } else {
      it('reads search tables (products, nutrients, translations) and is denied off_servings', async () => {
        const row = await actor.open(
          db,
          USER_A,
        )(async (tx) => {
          const { rows } = await tx.execute<{ brand: string | null; names: Record<string, string> | null }>(
            sql`select p.brand,
                       (select jsonb_object_agg(t.locale, t.name) from catalog.off_translations t where t.barcode = p.barcode) as names
                from catalog.off_products p join catalog.off_nutrients n using (barcode) where p.barcode = ${BARCODE}`,
          );
          return rows[0];
        });
        expect(row).toMatchObject({ brand: 'Testmarke', names: { de: 'Alpenmilch Schokolade' } });

        expect(
          await attempt(() =>
            rolledBack(
              (fn) => actor.open(db, USER_A)(fn),
              async (tx) =>
                (await tx.execute(sql`select 1 from catalog.off_servings where barcode = ${BARCODE}`)).rowCount ?? 0,
            ),
          ),
        ).toEqual({ denied: true });
      });
    }

    const tryAsA = (statement: SQL) =>
      rolledBack(
        (fn) => actor.open(db, USER_A)(fn),
        async (tx) => attempt(async () => (await tx.execute(statement)).rowCount ?? 0),
      );

    it.each([
      ['add a product', sql`insert into catalog.off_products (barcode, basis) values ('2999000000048', 'g')`],
      ['change a product', sql`update catalog.off_products set brand = 'x' where barcode = ${BARCODE}`],
      ['delete a product', sql`delete from catalog.off_products where barcode = ${BARCODE}`],
      ['change nutrients', sql`update catalog.off_nutrients set values = '{}' where barcode = ${BARCODE}`],
      ['rename a product', sql`update catalog.off_translations set name = 'x' where barcode = ${BARCODE}`],
      ['delete a serving', sql`delete from catalog.off_servings where barcode = ${BARCODE}`],
    ])('cannot %s', async (_, statement) => {
      expect(isBlocked(await tryAsA(statement))).toBe(true);
    });
  });
});

describe('OFF writes by the runtime roles', () => {
  it('lets enduva_api cache a product through the function only', async () => {
    const api = openDatabase(apiUrl());
    try {
      const name = await rolledBack(
        (fn) => withUserTx(api, claimsFor(USER_A), fn),
        async (tx) => {
          await upsert(tx, [{ code: '2999000000055', lang: 'de', product_name: 'Käse', nutriments: { fat_100g: 1 } }]);
          return (await stored(tx, '2999000000055'))?.keys;
        },
      );
      expect(name).toEqual(['kase']);
    } finally {
      await api.$client.end();
    }
  });

  it('keeps the importer and the shared writer from enduva_api', async () => {
    const api = openDatabase(apiUrl());
    try {
      const tryAsApi = (statement: SQL) =>
        rolledBack(
          (fn) => withUserTx(api, claimsFor(USER_A), fn),
          async (tx) => attempt(async () => (await tx.execute(statement)).rowCount ?? 0),
        );
      const products = JSON.stringify([{ code: '2999000000130', product_name: 'x' }]);
      expect(isBlocked(await tryAsApi(sql`select catalog.off_import_products(${products}::jsonb, false)`))).toBe(true);
      expect(isBlocked(await tryAsApi(sql`select catalog.off_write(${products}::jsonb, 'import')`))).toBe(true);
    } finally {
      await api.$client.end();
    }
  });

  it('gives enduva_worker no way to write it', async () => {
    const worker = openDatabase(workerUrl());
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
  const read = async () =>
    (
      await readProducts(
        Readable.from(readFileSync(new URL('../fixtures/off/products.jsonl', import.meta.url), 'utf8')),
        { countries: ['germany'], limit: 100 },
      )
    ).products;
  // The fixture's barcodes don't start with 2999, the lookups the other tests cache do.
  const count = async (tx: Transaction) =>
    (
      await tx.execute<{ products: number; imported: number; names: number; nutella: string | null }>(
        sql`select (select count(*)::int from catalog.off_products where barcode not like '2999%') as products,
                   (select count(*)::int from catalog.off_products where imported_at is not null) as imported,
                   (select count(*)::int from catalog.off_translations where barcode not like '2999%') as names,
                   (select name from catalog.off_translations where barcode = '3017620422003' and locale = 'de') as nutella`,
      )
    ).rows[0]!;

  it('is idempotent, and the local seed holds the fixture', async () => {
    const products = await read();
    const counts = await rolledBack(
      (fn) => admin.transaction(fn),
      async (tx) => {
        const seeded = await count(tx);
        await tx.execute(sql.raw(toSql(products)));
        const once = await count(tx);
        await tx.execute(sql.raw(toSql(products)));
        return { seeded, once, twice: await count(tx) };
      },
    );
    const expected = { products: 12, imported: 12, names: 21, nutella: 'Nutella' };
    expect(counts).toEqual({ seeded: expected, once: expected, twice: expected });
  });

  it('adds new DACH barcodes in a delta after a full import prunes them', async () => {
    const products = await read();
    const [kept, dropped] = [products.slice(0, 5), products.slice(5)];
    const counts = await rolledBack(
      (fn) => admin.transaction(fn),
      async (tx) => {
        await tx.execute(sql.raw(toSql(kept)));
        const full = await count(tx);
        await tx.execute(sql.raw(toSql(products, { delta: true })));
        const delta = await count(tx);
        const unselected = (
          await tx.execute<{ n: number }>(
            sql`select count(*)::int as n from catalog.off_products
                where barcode in (select jsonb_array_elements(${JSON.stringify(dropped)}::jsonb) ->> 'code')`,
          )
        ).rows[0]!.n;
        return { full: full.imported, delta: delta.imported, products: delta.products, unselected };
      },
    );
    expect(counts).toEqual({ full: 5, delta: 12, products: 12, unselected: 7 });
  });

  it('keeps a product a lookup fetched when a full import drops it, only unmarked', async () => {
    const products = await read();
    const [a, others] = [products[0]!, products.slice(1)];
    const state = await rolledBack(
      (fn) => admin.transaction(fn),
      async (tx) => {
        await tx.execute(sql.raw(toSql(products)));
        await tx.execute(sql`select catalog.off_upsert_products(${JSON.stringify([a])}::jsonb)`);
        // A later import: a new transaction would have a later now(); move the earlier stamps back instead.
        await tx.execute(sql`update catalog.off_products set imported_at = imported_at - interval '1 day'
                             where imported_at is not null`);
        await tx.execute(sql.raw(toSql(others)));
        const row = (
          await tx.execute<{ imported: boolean; looked_up: boolean }>(
            sql`select imported_at is not null as imported, looked_up_at is not null as looked_up
                from catalog.off_products where barcode = ${a.code}`,
          )
        ).rows;
        return { row, ...(await count(tx)) };
      },
    );
    expect(state).toMatchObject({ row: [{ imported: false, looked_up: true }], products: 12, imported: 11 });
  });
});
