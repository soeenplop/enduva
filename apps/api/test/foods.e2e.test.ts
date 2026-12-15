// Food catalog (tasks 3.1, 3.2) against the LOCAL Supabase stack, with the BLS and OFF fixtures of supabase/seeds:
// "Vollkornbrot" and "whole grain bread" find BLS foods, brands find OFF products, every result carries its dataset's
// attribution, and an OFF barcode lookup caches what a stand-in for the OFF API returns.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

import { consentVersions, Food, FOOD_ATTRIBUTIONS, FoodSearchResult, Problem } from '@enduva/contracts';
import { createDatabase, type Database, withWorkerTx } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { matchItem } from '../src/ai/nutrition/matching.js';
import { FOOD_CATALOG_DATABASE } from '../src/foods/catalog-database.js';
import { provisionFoodCatalog } from '../src/foods/provision.js';
import { OffRateLimitedError, OffUnavailableError, type OffProducts } from '../src/foods/off-api.js';
import { createTestApp, http, testEnv } from './support.js';

const LOCAL_ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

/** Test-only barcodes (in-store prefix 2): the stand-in OFF API knows these; the cache is cleaned up after. */
const SCANNED = '2999100000016';
const UPC = '299910000002';
const UNREACHABLE = '2999100000030';
const RATE_LIMITED = '2999100000054';
const ICE_CREAM = '2999100000061';
const OIL = '2999100000078';
const ICE_CREAM_MIXED = '2999100000085';
const SOLID = '2999100000092';
const offApi: OffProducts & { calls: string[]; down: boolean } = {
  calls: [],
  down: false,
  async fetch(barcode) {
    this.calls.push(barcode);
    if (this.down || barcode === UNREACHABLE) throw new OffUnavailableError('down');
    if (barcode === RATE_LIMITED) throw new OffRateLimitedError('user rate limit');
    if (barcode === '2999100000980') return { product_name: 'Empty barcode', nutriments: {} };
    if (barcode === SCANNED)
      return {
        code: SCANNED,
        lang: 'de',
        product_name: 'Testmüsli Knusper',
        generic_name_de: 'Knuspermüsli',
        images: { front_de: { rev: '42' } },
        brands: 'Testmarke',
        quantity: '750 g',
        serving_quantity: 40,
        nutriments: { 'energy-kcal_100g': 420, proteins_100g: 9, fat_100g: 12, carbohydrates_100g: 65 },
      };
    // OFF spells UPC-A without the padding zero; legacy OFF beverages carry nutrition_data_per: '100g' with en:beverages.
    if (barcode === `0${UPC}`)
      return {
        code: UPC,
        lang: 'en',
        product_name: 'Test cola',
        nutriments: { 'energy-kcal_100g': 0 },
        quantity: '330 ml',
        product_quantity_unit: 'ml',
        nutrition_data_per: '100g',
        categories_tags: ['en:beverages', 'en:diet-sodas'],
        last_modified_t: 1796000000,
      };
    // Volume package labelled per 100 g (e.g. a 500 ml ice cream tub).
    if (barcode === ICE_CREAM)
      return {
        code: ICE_CREAM,
        lang: 'de',
        product_name: 'High Protein Eis',
        quantity: '500 ml',
        product_quantity_unit: 'ml',
        nutrition_data_per: '100g',
        categories_tags: ['en:desserts', 'en:ice-creams'],
        last_modified_t: 1796000000,
        nutriments: { 'energy-kcal_100g': 132 },
      };
    // Legacy OFF cooking oil (Rapso shape): nutrition_data_per is '100g' with en:vegetable-oils, values per 100 ml.
    if (barcode === OIL)
      return {
        code: OIL,
        lang: 'de',
        product_name: 'Rapso Rapsöl',
        quantity: '750 ml',
        product_quantity: 750,
        product_quantity_unit: 'ml',
        nutrition_data_per: '100g',
        categories_tags: ['en:fats', 'en:vegetable-fats', 'en:vegetable-oils', 'en:rapeseed-oils'],
        last_modified_t: 1796000000,
        nutriments: { 'energy-kcal_100g': 824, fat_100g: 92 },
      };
    // Ice cream with mixed volume + gram quantity ("500 ml (290 g)"): g basis, package uses 290 g.
    if (barcode === ICE_CREAM_MIXED)
      return {
        code: ICE_CREAM_MIXED,
        lang: 'de',
        product_name: 'High Protein Eis Double Chocolate',
        quantity: '500 ml (290 g)',
        product_quantity: 500,
        product_quantity_unit: 'ml',
        nutrition_data_per: '100g',
        categories_tags: ['en:desserts', 'en:ice-creams'],
        last_modified_t: 1796000000,
        nutriments: { 'energy-kcal_100g': 132, proteins_100g: 10 },
      };
    // Solid food with explicit 30 g portion and 500 g package.
    if (barcode === SOLID)
      return {
        code: SOLID,
        lang: 'de',
        product_name: 'Bio Haferflocken',
        quantity: '500 g',
        product_quantity: 500,
        product_quantity_unit: 'g',
        serving_quantity: 30,
        serving_quantity_unit: 'g',
        nutrition_data_per: '100g',
        last_modified_t: 1796000000,
        nutriments: { 'energy-kcal_100g': 370, proteins_100g: 13.5 },
      };
    return null;
  },
};

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: foods e2e tests need `db:start` + `db:reset`');

describe.skipIf(auth === undefined)('food catalog (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let user: Session;

  beforeAll(async () => {
    if (auth === undefined) return;
    app = await createTestApp(
      testEnv({
        DATABASE_URL: LOCAL_POOLER_URL,
        AUTH_ISSUER: auth.issuer,
        SUPABASE_URL: auth.issuer.replace(/\/auth\/v1$/, ''),
        SUPABASE_SECRET_KEY: auth.secretKey,
      }),
      { offProducts: offApi },
    );
    user = await createUser(auth);
  });

  afterAll(async () => {
    await purgeTestBarcodes();
    await app?.close();
    if (user) await deleteUser(auth!, user.userId);
  });

  const get = (path: string) => http(app).get(path).set('authorization', `Bearer ${user.accessToken}`);
  const search = async (query: string) => {
    const res = await get(`/v1/foods?${query}`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    return FoodSearchResult.parse(res.body);
  };

  it('finds Vollkornbrot in German, exact match first, with the BLS attribution', async () => {
    const result = await search('q=Vollkornbrot&locale=de');
    expect(result.items[0]).toMatchObject({
      source: 'bls',
      ref: 'B101000',
      locale: 'de',
      name: 'Vollkornbrot',
      quantity: '1 Scheibe · 45 g',
    });
    expect(result.items[0]?.energyKcal).toBeGreaterThan(150);
    expect(result.items.map((item) => item.ref)).toEqual(expect.arrayContaining(['B106000', 'B107300']));
    expect(result.attributions).toEqual([FOOD_ATTRIBUTIONS.bls]);
  });

  it('finds "whole grain bread" in English through the alias', async () => {
    const result = await search('q=whole%20grain%20bread&locale=en');
    expect(result.items[0]).toMatchObject({ source: 'bls', ref: 'B101000', locale: 'en', name: 'Wholemeal bread' });
    expect(result.attributions).toEqual([FOOD_ATTRIBUTIONS.bls]);
  });

  it('matches across locales, ignores accents and tolerates typos', async () => {
    expect((await search('q=apple&locale=de')).items[0]).toMatchObject({ ref: 'F110100', name: 'Apfel roh' });
    expect((await search('q=huhnerei&locale=de')).items[0]).toMatchObject({ ref: 'E111100' });
    expect((await search('q=banan&locale=en')).items[0]).toMatchObject({ ref: 'F503100' });
  });

  it('finds a BLS compound through the main-database fallback', async () => {
    expect((await search('q=Haferflocken&locale=de')).items).toContainEqual(
      expect.objectContaining({ ref: 'C133000', name: 'Hafer Flocken' }),
    );
  });

  it('returns nothing, and no attribution, without a match', async () => {
    expect(await search('q=zzzqqq')).toEqual({ items: [], attributions: [] });
  });

  it.each(['', 'q=', `q=${'x'.repeat(101)}`, 'q=brot&limit=0', 'q=brot&limit=51', 'q=brot&locale=fr', 'q=brot&x=1'])(
    'rejects the query %j',
    async (query) => {
      const res = await get(`/v1/foods?${query}`);
      expect(res.status).toBe(400);
      expect(Problem.parse(res.body).code).toBe('bad_request');
    },
  );

  it('reads one food with nutrients, servings and attribution', async () => {
    const res = await get('/v1/foods/bls/B101000?locale=en');
    expect(res.status).toBe(200);
    const food = Food.parse(res.body);
    expect(food).toMatchObject({
      source: 'bls',
      ref: 'B101000',
      locale: 'en',
      name: 'Wholemeal bread',
      note: null,
      servings: [{ unit: 'slice', grams: 45 }],
      attribution: FOOD_ATTRIBUTIONS.bls,
    });
    expect(food.nutrients.energyKcal).toBeGreaterThan(150);
    expect(food.nutrients.protein).toBeGreaterThan(0);
  });

  it('keeps a missing value null rather than 0', async () => {
    const food = Food.parse((await get('/v1/foods/bls/S151000?locale=de')).body);
    expect(food.note).toBe('Enthält Maltotriose (15,9 g/100g)');
    expect(Object.values(food.nutrients)).toContain(null);
  });

  it.each([
    ['/v1/foods/bls/Z000000', 404, 'not_found'],
    ['/v1/foods/off/12345', 400, 'bad_request'],
    ['/v1/foods/off/4000417025005x', 400, 'bad_request'],
    ['/v1/foods/food/4000417025005', 400, 'bad_request'],
    ['/v1/foods/bls/B101000?locale=fr', 400, 'bad_request'],
  ])('answers %s with %i', async (path, status, code) => {
    const res = await get(path);
    expect(res.status).toBe(status);
    expect(Problem.parse(res.body).code).toBe(code);
  });

  it('needs a signed-in user', async () => {
    expect((await http(app).get('/v1/foods?q=brot')).status).toBe(401);
  });

  describe('Open Food Facts', () => {
    it('finds a product by name or brand, with brand, basis and the OFF attribution', async () => {
      const result = await search('q=nutella&locale=de');
      expect(result.items[0]).toMatchObject({
        source: 'off',
        ref: '3017620422003',
        name: 'Nutella',
        brand: 'Ferrero',
        quantity: '400 g e',
        basis: 'g',
        energyKcal: 539,
      });
      expect(result.attributions).toEqual([FOOD_ATTRIBUTIONS.off]);
      expect((await search('q=lindt&locale=de')).items[0]).toMatchObject({ ref: '3046920029759', brand: 'Lindt' });
      expect((await search('q=haferdrink&locale=de')).items[0]).toMatchObject({ basis: 'ml' });
    });

    it('ranks the generic BLS food before branded products and credits both datasets', async () => {
      const result = await search('q=schokolade&locale=de');
      expect(result.items[0]).toMatchObject({ source: 'bls', ref: 'S539900' });
      expect(result.items.map((item) => item.source)).toContain('off');
      expect(result.attributions).toEqual([FOOD_ATTRIBUTIONS.bls, FOOD_ATTRIBUTIONS.off]);
    });

    it('reads a seeded product without asking OFF', async () => {
      offApi.calls.length = 0;
      const res = await get('/v1/foods/off/3017620422003?locale=de');
      expect(res.status).toBe(200);
      expect(Food.parse(res.body)).toMatchObject({
        source: 'off',
        brand: 'Ferrero',
        quantity: '400 g e',
        basis: 'g',
        servings: [{ unit: 'package', grams: 400 }],
        attribution: FOOD_ATTRIBUTIONS.off,
      });
      // OFF has no water value: missing, not 0.
      expect(Food.parse(res.body).nutrients.water).toBeNull();
      // Seeded beverage (1 L bottle, 250 ml serving) exposes both ml portion and package servings.
      const cola = await get('/v1/foods/off/5449000054227?locale=en');
      expect(cola.status).toBe(200);
      expect(Food.parse(cola.body)).toMatchObject({
        basis: 'ml',
        servings: [
          { unit: 'portion', grams: 250 },
          { unit: 'package', grams: 1000 },
        ],
      });
      expect(offApi.calls).toEqual([]);
    });

    it('looks an unknown barcode up at OFF once and caches it', async () => {
      offApi.calls.length = 0;
      const first = await get(`/v1/foods/off/${SCANNED}?locale=en`);
      expect(first.status).toBe(200);
      expect(Food.parse(first.body)).toMatchObject({
        ref: SCANNED,
        locale: 'de',
        name: 'Testmüsli Knusper',
        brand: 'Testmarke',
        designation: 'Knuspermüsli',
        imageUrl: expect.stringContaining('/front_de.42.200.jpg'),
        servings: [
          { unit: 'portion', grams: 40 },
          { unit: 'package', grams: 750 },
        ],
      });
      expect((await get(`/v1/foods/off/${SCANNED}`)).status).toBe(200);
      expect(offApi.calls).toEqual([SCANNED]);
      expect((await search('q=testmusli')).items[0]).toMatchObject({ source: 'off', ref: SCANNED });
    });

    it('does not cache a barcode with no nutrients', async () => {
      expect((await get('/v1/foods/off/2999100000980')).status).toBe(404);
      const stored = await withAdmin((client) =>
        client.query("select from app.off_products where barcode='2999100000980'"),
      );
      expect(stored.rowCount).toBe(0);
    });

    it('stores UPC-A zero-padded to EAN-13', async () => {
      const res = await get(`/v1/foods/off/${UPC}`);
      expect(res.status).toBe(200);
      expect(Food.parse(res.body)).toMatchObject({ ref: `0${UPC}`, name: 'Test cola', basis: 'ml' });
    });

    it('answers an unknown barcode with 404, an unreachable OFF with 503 and a used-up user allowance with 429', async () => {
      const unknown = await get('/v1/foods/off/2999100000047');
      expect(unknown.status).toBe(404);
      expect(Problem.parse(unknown.body).code).toBe('not_found');
      const down = await get(`/v1/foods/off/${UNREACHABLE}`);
      expect(down.status).toBe(503);
      expect(Problem.parse(down.body).code).toBe('food_source_unavailable');
      const limited = await get(`/v1/foods/off/${RATE_LIMITED}`);
      expect(limited.status).toBe(429);
      expect(Problem.parse(limited.body).code).toBe('rate_limited');
    });

    it('serves a stale product while OFF is down', async () => {
      expect((await get(`/v1/foods/off/${SCANNED}`)).status).toBe(200);
      await withAdmin((client) =>
        client.query(`update app.off_products set synced_at = now() - interval '31 days' where barcode = $1`, [
          SCANNED,
        ]),
      );
      offApi.down = true;
      try {
        offApi.calls.length = 0;
        const res = await get(`/v1/foods/off/${SCANNED}`);
        expect(res.status).toBe(200);
        expect(offApi.calls).toEqual([SCANNED]);
      } finally {
        offApi.down = false;
      }
    });

    it('refreshes a stale ml product on lookup and stores the per-100 g label basis despite a volume package', async () => {
      await withAdmin(async (client) => {
        await client.query(
          `insert into app.off_products (barcode, quantity, basis, synced_at, modified_at)
           values ($1, '500 ml', 'ml', 'epoch', to_timestamp(1796000000))`,
          [ICE_CREAM],
        );
        await client.query(`insert into app.off_nutrients (barcode, values) values ($1, '{"energy-kcal": 132}')`, [
          ICE_CREAM,
        ]);
        await client.query(
          `insert into app.off_translations (barcode, locale, name, search_key, search_compact)
           values ($1, 'de', 'High Protein Eis', 'high protein eis', 'highproteineis')`,
          [ICE_CREAM],
        );
      });
      offApi.calls.length = 0;
      const refreshed = await get(`/v1/foods/off/${ICE_CREAM}?locale=de`);
      expect(refreshed.status).toBe(200);
      expect(Food.parse(refreshed.body)).toMatchObject({
        ref: ICE_CREAM,
        basis: 'g',
        quantity: '500 ml',
        servings: [],
        nutrients: { energyKcal: 132 },
      });
      expect(offApi.calls).toEqual([ICE_CREAM]);
      // Now fresh: second read stays cached without hitting OFF again.
      expect((await get(`/v1/foods/off/${ICE_CREAM}?locale=de`)).status).toBe(200);
      expect(offApi.calls).toEqual([ICE_CREAM]);
    });

    it('keeps a legacy per-100 ml cooking oil in ml after stale refresh', async () => {
      await withAdmin(async (client) => {
        await client.query(
          `insert into app.off_products (barcode, quantity, basis, synced_at, modified_at)
           values ($1, '750 ml', 'ml', 'epoch', to_timestamp(1796000000))`,
          [OIL],
        );
        await client.query(
          `insert into app.off_nutrients (barcode, values) values ($1, '{"energy-kcal": 824, "fat": 92}')`,
          [OIL],
        );
        await client.query(
          `insert into app.off_translations (barcode, locale, name, search_key, search_compact)
           values ($1, 'de', 'Rapso Rapsöl', 'rapso rapsol', 'rapsorapsol')`,
          [OIL],
        );
      });
      offApi.calls.length = 0;
      const refreshed = await get(`/v1/foods/off/${OIL}?locale=de`);
      expect(refreshed.status).toBe(200);
      expect(Food.parse(refreshed.body)).toMatchObject({
        ref: OIL,
        basis: 'ml',
        servings: [{ unit: 'package', grams: 750 }],
        nutrients: { energyKcal: 824, fat: 92 },
      });
      expect(offApi.calls).toEqual([OIL]);
      // Now fresh: second read stays cached without hitting OFF again.
      expect((await get(`/v1/foods/off/${OIL}?locale=de`)).status).toBe(200);
      expect(offApi.calls).toEqual([OIL]);
    });

    it('derives package from mixed volume/gram quantity and portion + package for solids', async () => {
      offApi.calls.length = 0;
      const mixed = await get(`/v1/foods/off/${ICE_CREAM_MIXED}?locale=de`);
      expect(mixed.status).toBe(200);
      expect(Food.parse(mixed.body)).toMatchObject({
        ref: ICE_CREAM_MIXED,
        basis: 'g',
        quantity: '500 ml (290 g)',
        servings: [{ unit: 'package', grams: 290 }],
      });

      const solid = await get(`/v1/foods/off/${SOLID}?locale=de`);
      expect(solid.status).toBe(200);
      expect(Food.parse(solid.body)).toMatchObject({
        ref: SOLID,
        basis: 'g',
        quantity: '500 g',
        servings: [
          { unit: 'portion', grams: 30 },
          { unit: 'package', grams: 500 },
        ],
      });
      expect(offApi.calls).toEqual([ICE_CREAM_MIXED, SOLID]);
    });
  });
});

async function withAdmin<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: LOCAL_ADMIN_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Removes what the lookup tests cached. */
function purgeTestBarcodes() {
  return withAdmin((client) => client.query(`delete from app.off_products where barcode like '%29991%'`));
}

const docker = promisify(execFile);
const CATALOG_IMAGE = 'postgres:18.7-trixie@sha256:64c8b0d31e4ab6ea665e8426ea406a94bf52de3c05b3a4a8bf713704eefa9328';
const REGRESSION_PRODUCTS = [
  // Earlier barcodes would fill the OFF candidate window before either preference is applied.
  ...Array.from({ length: 200 }, (_, i) => ({
    code: String(2999000000000 + i),
    product_name_de: 'Testmilch',
    display: { market_DE: '1' },
  })),
  { code: '2999100000160', product_name_de: 'Testmilch', display: { market_DE: '1', store_rewe: '1' } },
  { code: '2999100000161', product_name_de: 'Testmilch', display: { market_DE: '1', store_aldi: '1' } },
  { code: '2999100000162', product_name_de: 'Testmilch', display: { market_AT: '1' } },

  { code: '2999100000504', product_name_de: 'Rankingprobe A' },
  { code: '2999100000511', product_name_de: 'Rankingprobe B' },
  { code: '4045357099136', product_name_de: 'Bresso Leichtgenuss feine Kräuter', brands: 'Bresso' },
  { code: '40594620', product_name_de: 'Tafel Meerrettich - naturscharf', brands: 'KOCHs' },
  { code: '2999100000108', product_name_de: 'Tafel-Meerrettich' },
  { code: '2999100000115', product_name_de: 'Rote Ingwer' },
];

describe.skipIf(auth === undefined)('dedicated food catalog (e2e, plain Postgres and local Supabase)', () => {
  const container = `enduva-e2e-food-catalog-${randomUUID()}`;
  let started = false;
  let owner: pg.Pool | undefined;
  let app: NestExpressApplication;
  let user: Session;
  let catalog: Database;

  beforeAll(async () => {
    if (auth === undefined) return;
    const ownerPassword = randomUUID();
    const appPassword = randomUUID();
    await docker(
      'docker',
      [
        'run',
        '--detach',
        '--rm',
        '--name',
        container,
        '--publish',
        '127.0.0.1::5432',
        '--env',
        'POSTGRES_USER=food_catalog',
        '--env',
        'POSTGRES_DB=food_catalog',
        '--env',
        'POSTGRES_PASSWORD',
        CATALOG_IMAGE,
      ],
      { env: { ...process.env, POSTGRES_PASSWORD: ownerPassword } },
    );
    started = true;
    const { stdout } = await docker('docker', ['port', container, '5432/tcp']);
    const host = stdout.trim();
    const ownerUrl = `postgresql://food_catalog:${ownerPassword}@${host}/food_catalog`;
    for (let attempt = 0; ; attempt++) {
      try {
        await docker('docker', ['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'food_catalog']);
        break;
      } catch (error) {
        if (attempt === 30) throw error;
        await delay(500);
      }
    }
    await provisionFoodCatalog({ ownerUrl, appPassword });
    owner = new pg.Pool({ connectionString: ownerUrl, max: 1 });
    await owner.query('select app.off_import_products($1::jsonb, false)', [
      JSON.stringify(REGRESSION_PRODUCTS.map((product) => ({ ...product, nutriments: { fat_100g: 0 } }))),
    ]);
    await owner.query(`
      insert into app.bls_foods (code) values ('Z999991'), ('Z999992');
      insert into app.bls_nutrients (bls_code, values) values ('Z999991', '{"ENERCC": 370}'), ('Z999992', '{"ENERCC": 35}');
      insert into app.bls_translations (bls_code, locale, name, aliases) values
        ('Z999991', 'de', 'Hafer Flocken', '{}'), ('Z999991', 'en', 'Oat flakes', '{}'),
        ('Z999992', 'de', 'Obstpüree', '{"Apfel Mus"}');
    `);
    // Reprovisioning an existing catalog preserves imported rows and refreshes the runtime credentials.
    await provisionFoodCatalog({ ownerUrl, appPassword });

    app = await createTestApp(
      testEnv({
        DATABASE_URL: LOCAL_POOLER_URL,
        FOOD_CATALOG_DATABASE_URL: `postgresql://food_catalog_app:${appPassword}@${host}/food_catalog`,
        AUTH_ISSUER: auth.issuer,
        PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
      }),
      { offProducts: offApi },
    );
    catalog = app.get<Database>(FOOD_CATALOG_DATABASE);
    user = await createUser(auth);
  }, 120_000);

  afterAll(async () => {
    try {
      await app?.close();
      await owner?.end();
      if (user) await deleteUser(auth!, user.userId);
    } finally {
      if (started) await docker('docker', ['rm', '-f', container]);
    }
  });

  const get = (path: string) => http(app).get(path).set('authorization', `Bearer ${user.accessToken}`);
  const search = async (term: string) => {
    const response = await get(`/v1/foods?q=${encodeURIComponent(term)}&locale=de`);
    expect(response.status).toBe(200);
    return FoodSearchResult.parse(response.body).items.map(({ ref }) => ref);
  };

  it.each([
    ['Bresso Leichtgenuss Feine Kräuter', '4045357099136'],
    ['Koch Tafelmeerrettich', '40594620'],
    ['Tafelmeerrettich', '2999100000108'],
    ['Haferflocken', 'Z999991'],
    ['Apfelmus', 'Z999992'],
  ])('finds %s in the dedicated catalog', async (query, ref) => {
    expect(await search(query)).toContain(ref);
  });

  it('promotes only the consenting owner’s favourite before the page limit', async () => {
    const other = await createUser(auth!);
    try {
      const bearer = 'Bearer ' + other.accessToken;
      const first = async () =>
        FoodSearchResult.parse(
          (await http(app).get('/v1/foods?q=rankingprobe&locale=de&limit=1').set('authorization', bearer)).body,
        ).items[0]?.ref;
      expect(await first()).toBe('2999100000504');
      const consent = await http(app)
        .put('/v1/me/consents/health_data')
        .set('authorization', bearer)
        .send({ granted: true, consentVersion: consentVersions.health_data, source: 'web' });
      expect(consent.status).toBe(200);
      expect(
        (
          await http(app)
            .put('/v1/me/consents/health_data')
            .set('authorization', 'Bearer ' + user.accessToken)
            .send({ granted: true, consentVersion: consentVersions.health_data, source: 'web' })
        ).status,
      ).toBe(200);
      const logged = await http(app)
        .post('/v1/diary/entries')
        .set('authorization', bearer)
        .send({
          date: new Date().toISOString().slice(0, 10),
          meal: 'breakfast',
          foodSource: 'off',
          foodRef: '2999100000511',
          name: 'Rankingprobe B',
          amount: 100,
          amountUnit: 'g',
          servingUnit: null,
          servingCount: null,
          nutrients: { energyKcal: 100 },
          source: 'manual',
        });
      expect(logged.status).toBe(201);
      expect(await first()).toBe('2999100000511');
      expect((await search('rankingprobe'))[0]).toBe('2999100000504');
      expect(
        (
          await http(app)
            .put('/v1/me/consents/health_data')
            .set('authorization', bearer)
            .send({ granted: false, source: 'web' })
        ).status,
      ).toBe(200);
      expect(await first()).toBe('2999100000504');
      expect(
        (
          await http(app)
            .put('/v1/me/consents/health_data')
            .set('authorization', bearer)
            .send({ granted: true, consentVersion: consentVersions.health_data, source: 'web' })
        ).status,
      ).toBe(200);
      const favourite = await http(app)
        .post('/v1/favourite-foods')
        .set('authorization', bearer)
        .send({ foodSource: 'off', foodRef: '2999100000504', name: 'Rankingprobe A' });
      expect(favourite.status).toBe(201);
      expect(await first()).toBe('2999100000504');
      expect((await search('rankingprobe'))[0]).toBe('2999100000504');
    } finally {
      await deleteUser(auth!, other.userId);
    }
  });

  it('does not compact two-letter tokens across a word boundary', async () => {
    expect(await search('rote ingwer')).toContain('2999100000115');
    expect(await search('ei')).not.toContain('2999100000115');
  });

  it('filters OFF by market and orders retailers before limiting results', async () => {
    const shopper = await createUser(auth!);
    try {
      const token = 'Bearer ' + shopper.accessToken;
      const find = async (country: string, retailers: string[], q = 'Testmilch') => {
        const profile = await http(app).get('/v1/me').set('authorization', token);
        const saved = await http(app)
          .patch('/v1/me')
          .set('authorization', token)
          .set('if-match', profile.headers.etag!)
          .send({ foodSearch: { country, retailers } });
        expect(saved.status).toBe(200);
        const response = await http(app)
          .get('/v1/foods')
          .query({ q, locale: 'de', limit: 1 })
          .set('authorization', token);
        return FoodSearchResult.parse(response.body).items.map((x) => x.ref);
      };
      expect(await find('DE', ['ALDI', 'REWE'])).toEqual(['2999100000161']);
      expect(await find('DE', ['REWE', 'ALDI'])).toEqual(['2999100000160']);
      expect(await find('AT', ['ALDI'])).toEqual(['2999100000162']);
      expect(await find('CH', [])).toEqual([]);
      expect(await find('CH', [], 'Haferflocken')).toEqual(['Z999991']);
      expect((await search('Testmilch'))[0]).toBe('2999000000000');
    } finally {
      await deleteUser(auth!, shopper.userId);
    }
  });

  it('uses the profile locale and reads detail from the catalog', async () => {
    // First request creates the profile. Set its locale on Supabase, where the dedicated catalog has no profiles.
    await get('/v1/foods/bls/Z999991?locale=en');
    await withAdmin((client) =>
      client.query("update app.profiles set locale = 'de' where user_id = $1", [user.userId]),
    );
    const detail = await get('/v1/foods/bls/Z999991');
    expect(detail.status).toBe(200);
    expect(Food.parse(detail.body)).toMatchObject({ name: 'Hafer Flocken', locale: 'de' });
    expect((await get('/v1/health/ready')).status).toBe(200);
  });

  it('normalizes malformed timestamps and keeps display metadata on the winning version', async () => {
    const products = [
      { code: '2999100000160', product_name_de: 'Test A', last_modified_t: 'unknown', display: { de: 'A' } },
      { code: '2999100000177', product_name_de: 'Test B', last_modified_t: 1700000000, display: { de: 'B' } },
      { code: '2999100000177', product_name_de: 'Older', last_modified_t: 'unknown', display: { de: 'Older' } },
    ];
    await owner!.query('select app.off_import_products($1::jsonb, false)', [
      JSON.stringify(products.map((product) => ({ ...product, nutriments: { fat_100g: 0 } }))),
    ]);
    const result = await owner!.query(
      "select display->>'de' as label from app.off_products where barcode in ('2999100000160','2999100000177') order by barcode",
    );
    expect(result.rows).toEqual([{ label: 'A' }, { label: 'B' }]);
  });

  it('writes barcode lookups through the runtime role in the dedicated catalog', async () => {
    offApi.calls.length = 0;
    expect((await get(`/v1/foods/off/${SCANNED}`)).status).toBe(200);
    expect((await get(`/v1/foods/off/${SCANNED}`)).status).toBe(200);
    expect(offApi.calls).toEqual([SCANNED]);
    expect(await search('Testmüsli Knusper')).toContain(SCANNED);
    const stored = await withAdmin((client) =>
      client.query('select from app.off_products where barcode = $1', [SCANNED]),
    );
    expect(stored.rowCount).toBe(0);
  });

  it('refuses search and detail with an explicit locale once the session is signed out', async () => {
    const signedOut = await createUser(auth!);
    try {
      const bearer = `Bearer ${signedOut.accessToken}`;
      expect((await http(app).get('/v1/foods?q=Apfelmus&locale=de').set('authorization', bearer)).status).toBe(200);
      const logout = await fetch(`${auth!.issuer}/logout?scope=local`, {
        method: 'POST',
        headers: { apikey: auth!.publishableKey, authorization: bearer },
      });
      expect(logout.status).toBe(204);
      // The access token is still unexpired; the session check refuses it before the catalog is queried.
      for (const path of ['/v1/foods?q=Apfelmus&locale=de', '/v1/foods/bls/Z999992?locale=de']) {
        const response = await http(app).get(path).set('authorization', bearer);
        expect(response.status).toBe(401);
        expect(Problem.parse(response.body).code).toBe('unauthorized');
      }
    } finally {
      await deleteUser(auth!, signedOut.userId);
    }
  });

  it('does not grant direct writes, importer execution, or ownership to the runtime role', async () => {
    const { rows } = await catalog.$client.query<{ proname: string }>(`
      select proname from pg_proc where pronamespace = 'app'::regnamespace
      and has_function_privilege(current_user, oid, 'execute') order by proname
    `);
    expect(rows.map(({ proname }) => proname)).toEqual([
      'food_search_compact',
      'food_search_key',
      'off_upsert_products',
    ]);
    for (const statement of [
      'delete from app.off_products',
      "select app.off_import_products('[]', false)",
      "select app.off_normalise('{}')",
      'set role enduva_owner',
      'create table app.owner_only (id integer)',
    ]) {
      await expect(catalog.$client.query(statement)).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('ranks catalog hits with the matching user’s custom foods on Supabase', async () => {
    const worker = createDatabase({
      connectionString: 'postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:54322/postgres',
      max: 1,
    });
    try {
      await withAdmin(async (client) => {
        await client.query('begin');
        await client.query('insert into app.profiles (user_id) values ($1) on conflict do nothing', [user.userId]);
        await client.query("select set_config('request.jwt.claims', $1, true)", [
          JSON.stringify({ sub: user.userId, role: 'authenticated' }),
        ]);
        await client.query(
          `insert into app.custom_foods (id, user_id, name, basis, nutrients, origin)
          values (gen_random_uuid(), $1, 'Haferflocken', 'g', '{"energyKcal":370}', 'manual')`,
          [user.userId],
        );
        await client.query('commit');
      });
      const results = await withWorkerTx(worker, user.userId, (tx) =>
        matchItem(
          tx,
          {
            id: 'item-1',
            name: 'Haferflocken',
            searchTerm: 'Haferflocken',
            grams: 100,
            confidence: 'high',
            nutrients: {
              energyKcal: 370,
              energyKj: null,
              protein: null,
              fat: null,
              saturatedFat: null,
              carbohydrate: null,
              sugar: null,
              fibre: null,
              salt: null,
              water: null,
              alcohol: null,
            },
          },
          'de',
          catalog,
        ),
      );
      expect(results.findIndex(({ source }) => source === 'custom')).toBe(0);
      expect(results).toContainEqual(expect.objectContaining({ source: 'bls', ref: 'Z999991' }));
    } finally {
      await worker.$client.end();
    }
  });
});
