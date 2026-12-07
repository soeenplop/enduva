// The Open Food Facts importer (task 3.2) on a fixture of 12 real OFF products sold in Germany.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { openSource, pick, readProducts, toSql, TopProducts } from '../scripts/import-off.mjs';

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

describe('pick', () => {
  it('keeps the stored fields and the nutrients per 100 g only', () => {
    const picked = pick(
      product({
        unique_scans_n: 7,
        ingredients_text: 'dropped',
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
        code: '4000000000001',
        product_name: 'Testprodukt',
        nutriments: { 'energy-kj_100g': 418, proteins_100g: 1, fat_100g: 2, carbohydrates_100g: 3 },
      },
    });
  });

  it.each([
    ['sold elsewhere only', { countries_tags: ['en:france'] }],
    ['no barcode', { code: 'abc' }],
    ['no name', { product_name: ' ' }],
    ['marked without nutrition data', { no_nutrition_data: 'on' }],
    ['no energy', { nutriments: { proteins_100g: 1, fat_100g: 2, carbohydrates_100g: 3 } }],
    ['a macro missing', { nutriments: { 'energy-kcal_100g': 100, proteins_100g: 1, fat_100g: 2 } }],
  ])('drops a product %s', (_, overrides) => {
    expect(pick(product(overrides), DACH)).toBeUndefined();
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
});

describe('readProducts', () => {
  it('reads the fixture: 12 products sold in Germany, the most scanned first', async () => {
    const result = await readProducts(Readable.from(fixture), { countries: ['germany'], limit: 50 });
    expect(result).toMatchObject({ lines: 12, malformed: 0, matched: 12, lastModified: '2026-12-06T20:12:25.000Z' });
    expect(result.products[0]).toMatchObject({ code: '3329770077003', brands: 'Yoplait' });
    expect(result.products.map((p) => p.code)).toContain('3017620422003');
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
  it('matches the committed local seed (supabase/seeds/off-fixture.sql)', async () => {
    const { products } = await readProducts(Readable.from(fixture), {
      countries: ['germany', 'austria', 'switzerland'],
      limit: 50_000,
    });
    const seed = readFileSync(new URL('../../../supabase/seeds/off-fixture.sql', import.meta.url), 'utf8');
    expect(seed).toContain(`begin;\n\n${toSql(products)}\n\ncommit;\n`);
  });

  it('writes batches of 1000 and quotes text safely', () => {
    const many = Array.from({ length: 1001 }, (_, i) => ({ code: `${40000000 + i}`, product_name: "Bauer's" }));
    const sql = toSql(many);
    expect(sql.match(/select app\.off_upsert_products/g)).toHaveLength(2);
    expect(sql).toContain('"product_name":"Bauer\'\'s"');
  });
});
