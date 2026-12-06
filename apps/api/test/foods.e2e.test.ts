// Food catalog (task 3.1) against the LOCAL Supabase stack, with the BLS fixture of supabase/seeds/bls-fixture.sql:
// "Vollkornbrot" and "whole grain bread" find BLS foods, every result carries the BLS attribution.
import { Food, FOOD_ATTRIBUTIONS, FoodSearchResult, Problem } from '@enduva/contracts';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { createTestApp, http, testEnv } from './support.js';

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
    );
    user = await createUser(auth);
  });

  afterAll(async () => {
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
    expect(result.items[0]).toMatchObject({ source: 'bls', ref: 'B101000', locale: 'de', name: 'Vollkornbrot' });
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
    ['/v1/foods/off/4000417025005', 400, 'bad_request'],
    ['/v1/foods/bls/B101000?locale=fr', 400, 'bad_request'],
  ])('answers %s with %i', async (path, status, code) => {
    const res = await get(path);
    expect(res.status).toBe(status);
    expect(Problem.parse(res.body).code).toBe(code);
  });

  it('needs a signed-in user', async () => {
    expect((await http(app).get('/v1/foods?q=brot')).status).toBe(401);
  });
});
