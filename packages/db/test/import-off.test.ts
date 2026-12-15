// The Open Food Facts importer (task 3.2) on a fixture of 12 real OFF products sold in Germany.
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import {
  openSource,
  parseLimit,
  pick,
  PRUNE,
  readProducts,
  sourceLabel,
  toSql,
  TopProducts,
} from '../scripts/import-off.mjs';

const fixturePath = fileURLToPath(new URL('fixtures/off/products.jsonl', import.meta.url));
const fixture = readFileSync(fixturePath, 'utf8');
const DACH = new Set(['en:germany', 'en:austria', 'en:switzerland']);
const product = (overrides: Record<string, unknown> = {}) => ({
  code: '4000000000001',
  countries_tags: ['en:germany'],
  product_name: 'Testprodukt',
  nutriments: { 'energy-kcal_100g': 100, proteins_100g: 1, fat_100g: 2, carbohydrates_100g: '3' },
  ...overrides,
});
const lines = (...items: unknown[]) => Readable.from(items.map((item) => `${JSON.stringify(item)}\n`).join(''));

describe('full-import limits', () => {
  it('defaults to all and keeps low-scan DACH products with all', async () => {
    expect(parseLimit(undefined)).toBe(Infinity);
    const products = [
      product({ unique_scans_n: 100 }),
      product({ code: '4045357099136', product_name_de: 'Bresso Leichtgenuss feine Kräuter', unique_scans_n: 10 }),
      product({
        code: '40594620',
        product_name_de: 'Tafel Meerrettich - naturscharf',
        brands: 'KOCHs',
        unique_scans_n: 2,
      }),
    ];
    const read = (limit: string) =>
      readProducts(lines(...products), { countries: ['germany'], limit: parseLimit(limit) });
    expect((await read('1')).products.map(({ code }) => code)).toEqual(['4000000000001']);
    expect((await read('all')).products.map(({ code }) => code)).toEqual([
      '4000000000001',
      '4045357099136',
      '40594620',
    ]);
  });

  it.each(['0', '-1', '1.5', 'Infinity', 'invalid'])('rejects %s', (value) => {
    expect(() => parseLimit(value)).toThrow('--limit must be a positive integer or all');
  });
});

describe('pick', () => {
  it('keeps the stored fields and the nutrients per 100 g only', () => {
    const picked = pick(
      product({
        unique_scans_n: 7,
        ingredients_text: 'dropped',
        product_quantity: 750,
        product_quantity_unit: 'ml',
        nutrition_data_per: '100g',
        categories_tags: ['en:fats', 'en:vegetable-oils', 'en:rapeseed-oils'],
        nutriments: {
          'energy-kj_100g': 418,
          proteins_100g: 1,
          fat_100g: 2,
          carbohydrates_100g: 3,
          fat_serving: 1,
          sodium_100g: 0.1,
        },
      }),
      DACH,
    );
    expect(picked).toEqual({
      scans: 7,
      product: {
        display: { market_DE: '1' },
        code: '4000000000001',
        product_name: 'Testprodukt',
        product_quantity: 750,
        product_quantity_unit: 'ml',
        nutrition_data_per: '100g',
        categories_tags: ['en:vegetable-oils'],
        nutriments: { 'energy-kj_100g': 418, proteins_100g: 1, fat_100g: 2, carbohydrates_100g: 3 },
      },
    });
  });

  it('keeps every field needed by the SQL basis and serving rules for a volume-packaged cooking oil (Rapso)', () => {
    const picked = pick(
      {
        code: '9001466207911',
        countries_tags: ['en:germany', 'en:austria'],
        lang: 'de',
        product_name: 'Rapso 100% reines Rapsöl',
        brands: 'Rapso',
        quantity: '750 ml',
        product_quantity: 750,
        product_quantity_unit: 'ml',
        nutrition_data_per: '100g',
        categories_tags: ['en:fats', 'en:vegetable-fats', 'en:vegetable-oils', 'en:rapeseed-oils'],
        unique_scans_n: 42,
        last_modified_t: 1796000000,
        nutriments: {
          'energy-kcal_100g': 824,
          fat_100g: 92,
          proteins_100g: 0,
          carbohydrates_100g: 0,
        },
      },
      DACH,
    );
    expect(picked).toEqual({
      scans: 42,
      product: {
        display: { market_DE: '1', market_AT: '1' },
        code: '9001466207911',
        lang: 'de',
        product_name: 'Rapso 100% reines Rapsöl',
        brands: 'Rapso',
        quantity: '750 ml',
        product_quantity: 750,
        product_quantity_unit: 'ml',
        nutrition_data_per: '100g',
        categories_tags: ['en:vegetable-oils'],
        last_modified_t: 1796000000,
        nutriments: { 'energy-kcal_100g': 824, fat_100g: 92, proteins_100g: 0, carbohydrates_100g: 0 },
      },
    });
  });

  it.each([
    ['sold elsewhere only', { countries_tags: ['en:france'] }],
    ['no barcode', { code: 'abc' }],
    ['no name', { product_name: ' ' }],
    ['marked without nutrition data', { no_nutrition_data: 'on' }],
    ['marked without nutrition data (boolean)', { no_nutrition_data: true }],
    [
      'with an unknown macro',
      { nutriments: { 'energy-kcal_100g': 100, proteins_100g: 'unknown', fat_100g: 2, carbohydrates_100g: 3 } },
    ],
    [
      'with a negative macro',
      { nutriments: { 'energy-kcal_100g': 100, proteins_100g: 1, fat_100g: -1, carbohydrates_100g: 3 } },
    ],
    [
      'with energy out of range',
      { nutriments: { 'energy-kcal_100g': 9000, proteins_100g: 1, fat_100g: 2, carbohydrates_100g: 3 } },
    ],
    ['no energy', { nutriments: { proteins_100g: 1, fat_100g: 2, carbohydrates_100g: 3 } }],
    ['a macro missing', { nutriments: { 'energy-kcal_100g': 100, proteins_100g: 1, fat_100g: 2 } }],
  ])('drops a product %s', (_, overrides) => {
    expect(pick(product(overrides), DACH)).toBeUndefined();
  });

  it('accepts numeric strings with a comma and keeps only the valid nutrients', () => {
    const picked = pick(
      product({
        nutriments: {
          'energy-kj_100g': ' 418,5 ',
          proteins_100g: '1.5',
          fat_100g: 0,
          carbohydrates_100g: 3,
          sugars_100g: 'n/a',
        },
      }),
      DACH,
    );
    expect(picked?.product.nutriments).toEqual({
      'energy-kj_100g': ' 418,5 ',
      proteins_100g: '1.5',
      fat_100g: 0,
      carbohydrates_100g: 3,
    });
  });

  it('stores the canonical barcode, a UPC-A zero-padded like catalog.off_normalise()', () => {
    expect(pick(product({ code: ' 012345678905 ' }), DACH)?.product.code).toBe('0012345678905');
    expect(pick(product({ code: '40000000' }), DACH)?.product.code).toBe('40000000');
  });
});

describe('TopProducts', () => {
  it('keeps the most scanned, then the most complete, then by barcode', () => {
    const top = new TopProducts(3);
    const item = (code: string, scans: number, completeness = 0) => ({ product: { code, completeness }, scans });
    for (const entry of [item('5', 1), item('4', 9), item('3', 1, 0.5), item('2', 1), item('1', 0), item('6', 2)])
      top.add(entry);
    expect(top.products().map((p) => p.code)).toEqual(['4', '6', '3']);
  });

  it('lets a later line of the same barcode replace the earlier one', () => {
    const top = new TopProducts(5);
    top.add({ product: { code: '1', product_name: 'old' }, scans: 1 });
    top.add({ product: { code: '1', product_name: 'new' }, scans: 1 });
    expect(top.products()).toEqual([{ code: '1', product_name: 'new' }]);
  });

  it('ranks a barcode by its better line, so a later, weaker line cannot let a cut product in', () => {
    // Limit 2 cuts at 4 entries: the first cut drops C and D, then A comes again with fewer scans.
    const top = new TopProducts(2);
    const lines = [
      ['A', 100],
      ['B', 90],
      ['C', 80],
      ['D', 70],
      ['A', 60],
    ] as const;
    for (const [code, scans] of lines) top.add({ product: { code, scans }, scans });
    expect(top.products()).toEqual([
      { code: 'A', scans: 60 },
      { code: 'B', scans: 90 },
    ]);
  });
});

describe('readProducts', () => {
  it('reads the fixture: 12 products sold in Germany, the most scanned first', async () => {
    const result = await readProducts(Readable.from(fixture), { countries: ['germany'], limit: 50 });
    expect(result).toMatchObject({ lines: 12, malformed: 0, matched: 12, lastModified: '2026-12-06T20:12:25.000Z' });
    expect(result.products[0]).toMatchObject({ code: '3329770077003', brands: 'Yoplait' });
    expect(result.products.map((p) => p.code)).toContain('3017620422003');
  });

  it('counts a UPC-A and its EAN-13 form as one product', async () => {
    const result = await readProducts(
      lines(
        product({ code: '012345678905', product_name: 'old' }),
        product({ code: '0012345678905', product_name: 'new' }),
      ),
      { countries: ['germany'], limit: 5 },
    );
    expect(result.products).toMatchObject([{ code: '0012345678905', product_name: 'new' }]);
  });

  it('applies the limit and the countries', async () => {
    const result = await readProducts(lines(product(), product({ code: '40000000', countries_tags: ['en:austria'] })), {
      countries: ['austria'],
      limit: 1,
    });
    expect(result.products.map((p) => p.code)).toEqual(['40000000']);
  });

  it('tolerates a rare malformed line but fails a broken dump', async () => {
    const good = Array.from({ length: 20 }, (_, i) => `${JSON.stringify(product({ code: `${40000000 + i}` }))}\n`);
    const tolerated = await readProducts(Readable.from(`${good.join('')}{"code":\n`), {
      countries: ['germany'],
      limit: 50,
    });
    expect(tolerated).toMatchObject({ lines: 21, malformed: 1, matched: 20 });
    await expect(
      readProducts(Readable.from(`${good.join('')}${'{\n'.repeat(11)}`), { countries: ['germany'], limit: 50 }),
    ).rejects.toThrow(/11 of 31 lines are no JSON/);
  });
});

describe('openSource', () => {
  const dir = mkdtempSync(join(tmpdir(), 'off-import-'));

  it('gunzips a .gz file and hashes the bytes as stored', async () => {
    const gz = join(dir, 'products.jsonl.gz');
    const bytes = gzipSync(fixture);
    writeFileSync(gz, bytes);
    const opened = await openSource(gz);
    const result = await readProducts(opened.stream, { countries: ['germany'], limit: 50 });
    expect(result.products).toHaveLength(12);
    const { createHash } = await import('node:crypto');
    expect(opened.sha256()).toBe(createHash('sha256').update(bytes).digest('hex'));
  });

  it('fails a truncated download', async () => {
    const gz = join(dir, 'truncated.jsonl.gz');
    const bytes = gzipSync(fixture);
    writeFileSync(gz, bytes.subarray(0, bytes.length - 20));
    const opened = await openSource(gz);
    await expect(readProducts(opened.stream, { countries: ['germany'], limit: 50 })).rejects.toThrow(
      /unexpected end of file/,
    );
  });
});

describe('toSql', () => {
  it('matches the committed local seed (db/seeds/off-fixture.sql)', async () => {
    const { products } = await readProducts(Readable.from(fixture), {
      countries: ['germany', 'austria', 'switzerland'],
      limit: 50_000,
    });
    const seed = readFileSync(new URL('../../../db/seeds/off-fixture.sql', import.meta.url), 'utf8');
    expect(seed).toContain(`begin;\n\n${toSql(products)}\n\ncommit;\n`);
  });

  it('writes batches of 1000, quotes text safely and prunes after a full import only', () => {
    const many = Array.from({ length: 1001 }, (_, i) => ({ code: `${40000000 + i}`, product_name: "Bauer's" }));
    const full = toSql(many);
    expect(full.match(/select catalog\.off_import_products\(.*::jsonb, false\);/g)).toHaveLength(2);
    expect(full).toContain('"product_name":"Bauer\'\'s"');
    expect(full.endsWith(`\n${PRUNE.join('\n')}`)).toBe(true);
    expect(PRUNE.join('\n')).toMatch(
      /^delete from catalog\.off_products where imported_at < now\(\) and looked_up_at is null;\nupdate .* where imported_at < now\(\);$/,
    );
    const delta = toSql(many, { delta: true });
    expect(delta.match(/select catalog\.off_import_products\(.*::jsonb, false\);/g)).toHaveLength(2);
    expect(delta).not.toContain('delete');
  });
});

describe('the command line', () => {
  const run = (...args: string[]) =>
    promisify(execFile)(
      process.execPath,
      [fileURLToPath(new URL('../scripts/import-off.mjs', import.meta.url)), ...args],
      {
        env: { PATH: process.env.PATH },
      },
    );

  it('refuses --apply without an expected SHA-256', async () => {
    await expect(run('--source', fixturePath, '--apply')).rejects.toThrow(/--apply needs --sha256/);
  });

  it('refuses a file whose SHA-256 does not match, before connecting', async () => {
    await expect(run('--source', fixturePath, '--apply', '--sha256', '0'.repeat(64))).rejects.toThrow(
      /has SHA-256 [0-9a-f]{64}, expected 0{64}/,
    );
  });

  it('names a URL without its credentials', () => {
    expect(sourceLabel('https://user:pw@example.org/dump.jsonl.gz?X-Amz-Signature=secret#x')).toBe(
      'https://example.org/dump.jsonl.gz',
    );
    expect(sourceLabel('dump.jsonl')).toBe('dump.jsonl');
  });
});

describe('current OFF nutrition exports', () => {
  const nutrients = {
    'energy-kcal': { value: 120, unit: 'kcal' },
    fat: { value: 3, unit: 'g' },
    carbohydrates: { value: 20, unit: 'g' },
    proteins: { value: 4, unit: 'g' },
  };
  const current = (overrides: Record<string, unknown>) =>
    product({
      nutriments: {},
      nutrition: { aggregated_set: { per: '100ml', preparation: 'as_sold', nutrients, ...overrides } },
    });
  it('imports normalized values with the correct basis', () => {
    expect(pick(current({}), DACH)?.product).toMatchObject({
      nutrition_data_per: '100ml',
      nutriments: { 'energy-kcal_100g': 120, proteins_100g: 4 },
    });
  });
  it('rejects prepared, unscaled or incompatible values', () => {
    for (const change of [
      { preparation: 'prepared' },
      { per: 'serving' },
      { nutrients: { ...nutrients, fat: { value: 3, unit: 'mg' } } },
    ])
      expect(pick(current(change), DACH)).toBeUndefined();
  });
});

it('retains the selected front revision and generic name but no raw images or URLs', () => {
  const selected = pick(
    product({
      generic_name_de: '  Spaghettini ',
      stores_tags: ['ALDI Süd', 'rewe', 'Aldi Nord'],
      images: { selected: { front: { de: { rev: '381' }, en: { rev: '../bad' } } } },
    }),
    DACH,
  );
  expect(selected?.product['display']).toEqual({
    market_DE: '1',
    store_aldi: '1',
    store_rewe: '1',
    de: 'Spaghettini',
    front_de: '381',
  });
  expect(selected?.product).not.toHaveProperty('images');
});
