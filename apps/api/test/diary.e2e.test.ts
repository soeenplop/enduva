// Diary REST API (task 3.3) against the LOCAL Supabase stack: custom foods and favourites, diary and water entries
// with the health-data consent, a day with its totals, recents, and custom foods private to their owner.
import {
  consentVersions,
  CustomFood,
  CustomFoodList,
  type CustomFoodData,
  DiaryDay,
  DiaryEntry,
  DiaryEntryData,
  DiaryRecentList,
  FavouriteFoodList,
  SyncPullResponse,
} from '@enduva/contracts';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type * as z from 'zod';

import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: diary e2e tests need `db:start` + `db:reset`');

const food: CustomFoodData = {
  name: 'Granola',
  brand: 'Hausmarke',
  basis: 'g',
  nutrients: {
    energyKcal: 450,
    energyKj: null,
    protein: 10,
    fat: 15,
    saturatedFat: null,
    carbohydrate: 60,
    sugar: null,
    fibre: null,
    salt: null,
    water: null,
    alcohol: null,
  },
  servings: [{ unit: 'portion', grams: 60 }],
  origin: 'manual',
};
/** An entry as a client may send it: left-out nutrients are null. */
const entry = (overrides: Partial<z.input<typeof DiaryEntryData>>): z.input<typeof DiaryEntryData> => ({
  date: '2026-12-07',
  meal: 'breakfast',
  foodSource: null,
  foodRef: null,
  name: null,
  amount: null,
  amountUnit: null,
  servingUnit: null,
  servingCount: null,
  nutrients: { energyKcal: 100 },
  source: 'manual',
  ...overrides,
});

describe.skipIf(auth === undefined)('diary API (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  const created: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    app = await createTestApp(
      testEnv({
        DATABASE_URL: LOCAL_POOLER_URL,
        AUTH_ISSUER: auth.issuer,
        SUPABASE_URL: auth.issuer.replace(/\/auth\/v1$/, ''),
        SUPABASE_SECRET_KEY: auth.secretKey,
        PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
      }),
    );
  });

  afterAll(async () => {
    await app?.close();
    await Promise.allSettled(created.map((userId) => deleteUser(auth!, userId)));
  });

  const as = (user: Session) => ({ authorization: `Bearer ${user.accessToken}` });
  async function newUser(consent = true): Promise<Session> {
    const session = await createUser(auth!);
    created.push(session.userId);
    if (!consent) return session;
    const body = { granted: true, consentVersion: consentVersions.health_data, source: 'web' };
    expect((await http(app).put('/v1/me/consents/health_data').set(as(session)).send(body)).status).toBe(200);
    return session;
  }

  it('creates, lists, replaces and deletes custom foods and favourites, which devices then pull', async () => {
    const user = await newUser(false);
    const res = await http(app).post('/v1/custom-foods').set(as(user)).send(food);
    expect(res.status).toBe(201);
    expect(res.headers['etag']).toBe('"1"');
    const { id } = CustomFood.parse(res.body);
    const path = `/v1/custom-foods/${id}`;

    const edit = { ...food, name: 'Granola light' };
    expect((await http(app).put(path).set(as(user)).set('if-match', '"2"').send(edit)).status).toBe(412);
    const replaced = await http(app).put(path).set(as(user)).set('if-match', '"1"').send(edit);
    expect(replaced.body).toMatchObject({ id, version: 2, name: 'Granola light' });
    const list = CustomFoodList.parse((await http(app).get('/v1/custom-foods').set(as(user))).body);
    expect(list.items).toEqual([{ id, version: 2, ...edit }]);

    const favourite = { foodSource: 'custom', foodRef: id, name: 'Granola light' };
    expect((await http(app).post('/v1/favourite-foods').set(as(user)).send(favourite)).status).toBe(201);
    // One live favourite per food.
    const again = await http(app).post('/v1/favourite-foods').set(as(user)).send(favourite);
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'already_exists' });
    const favourites = FavouriteFoodList.parse((await http(app).get('/v1/favourite-foods').set(as(user))).body);
    expect(favourites.items.map((f) => f.foodRef)).toEqual([id]);

    expect((await http(app).delete(path).set(as(user)).set('if-match', '"2"')).status).toBe(204);
    expect((await http(app).get(path).set(as(user))).status).toBe(404);
    const pulled = SyncPullResponse.parse((await http(app).get('/v1/sync/pull').set(as(user))).body).changes;
    expect(pulled.find((c) => c.id === id)).toMatchObject({ entity: 'custom_food', version: 3, deleted: true });
  });

  it('needs the health-data consent to log entries and water', async () => {
    const user = await newUser(false);
    const res = await http(app).post('/v1/diary/entries').set(as(user)).send(entry({}));
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'consent_required' });
    const water = await http(app).post('/v1/diary/water').set(as(user)).send({ date: '2026-12-07', amountMl: 250 });
    expect(water.status).toBe(403);
  });

  it('returns a day with its entries by meal, water and totals, and the recents', async () => {
    const user = await newUser();
    const post = async (body: object) => {
      const res = await http(app).post('/v1/diary/entries').set(as(user)).send(body);
      expect(res.status).toBe(201);
      return DiaryEntry.parse(res.body);
    };
    const dinner = await post(
      entry({
        meal: 'dinner',
        foodSource: 'bls',
        foodRef: 'B100000',
        name: 'Vollkornbrot',
        amount: 100,
        amountUnit: 'g',
        servingUnit: 'slice',
        servingCount: 2,
        nutrients: { energyKcal: 200, protein: 7 },
      }),
    );
    const breakfast = await post(entry({ nutrients: { energyKcal: 300, fat: 10 } }));
    await post(
      entry({
        date: '2026-12-06',
        foodSource: 'bls',
        foodRef: 'B100000',
        name: 'Vollkornbrot',
        amount: 50,
        amountUnit: 'g',
      }),
    );
    await http(app).post('/v1/diary/water').set(as(user)).send({ date: '2026-12-07', amountMl: 250 });
    await http(app).post('/v1/diary/water').set(as(user)).send({ date: '2026-12-07', amountMl: 500 });

    const day = DiaryDay.parse((await http(app).get('/v1/diary/days/2026-12-07').set(as(user))).body);
    expect(day.entries.map((e) => e.id)).toEqual([breakfast.id, dinner.id]);
    expect(day.waterMl).toBe(750);
    expect(day.totals).toMatchObject({ energyKcal: 500, protein: 7, fat: 10, carbohydrate: null });
    expect((await http(app).get('/v1/diary/days/2026-13-01').set(as(user))).status).toBe(400);

    // One per food, as last logged; the quick-add isn't a food.
    const recents = DiaryRecentList.parse((await http(app).get('/v1/diary/recents').set(as(user))).body);
    expect(recents.items).toEqual([
      expect.objectContaining({ foodSource: 'bls', foodRef: 'B100000', amount: 50, lastDate: '2026-12-06' }),
    ]);
  });

  it('hides diary and water entries after the health-data consent is withdrawn, and still deletes them', async () => {
    const user = await newUser();
    const logged = DiaryEntry.parse(
      (
        await http(app)
          .post('/v1/diary/entries')
          .set(as(user))
          .send(entry({ foodSource: 'bls', foodRef: 'B100000', name: 'Vollkornbrot', amount: 50, amountUnit: 'g' }))
      ).body,
    );
    const water = await http(app).post('/v1/diary/water').set(as(user)).send({ date: '2026-12-07', amountMl: 250 });
    const revoked = await http(app)
      .put('/v1/me/consents/health_data')
      .set(as(user))
      .send({ granted: false, source: 'web' });
    expect(revoked.status).toBe(200);

    for (const path of [
      '/v1/diary/days/2026-12-07',
      '/v1/diary/recents',
      `/v1/diary/entries/${logged.id}`,
      `/v1/diary/water/${water.body.id}`,
    ]) {
      const res = await http(app).get(path).set(as(user));
      expect([path, res.status, res.body.code]).toEqual([path, 403, 'consent_required']);
    }
    const deleted = await http(app).delete(`/v1/diary/entries/${logged.id}`).set(as(user)).set('if-match', '"1"');
    expect(deleted.status).toBe(204);
  });

  it('sums day totals beyond one entry’s limits', async () => {
    const user = await newUser();
    for (let i = 0; i < 2; i++)
      await http(app)
        .post('/v1/diary/entries')
        .set(as(user))
        .send(entry({ nutrients: { energyKcal: 60_000 } }));
    const day = DiaryDay.parse((await http(app).get('/v1/diary/days/2026-12-07').set(as(user))).body);
    expect(day.totals.energyKcal).toBe(120_000);
  });

  it("keeps custom foods private: another user can't read, list, replace or delete them", async () => {
    const [owner, other] = [await newUser(false), await newUser(false)];
    const { id } = CustomFood.parse((await http(app).post('/v1/custom-foods').set(as(owner)).send(food)).body);
    const path = `/v1/custom-foods/${id}`;

    expect((await http(app).get(path).set(as(other))).status).toBe(404);
    expect((await http(app).get('/v1/custom-foods').set(as(other))).body).toEqual({ items: [] });
    expect((await http(app).put(path).set(as(other)).set('if-match', '"1"').send(food)).status).toBe(404);
    expect((await http(app).delete(path).set(as(other)).set('if-match', '"1"')).status).toBe(404);
    expect((await http(app).get(path).set(as(owner))).body).toMatchObject({ id, version: 1, name: 'Granola' });
  });

  it('logs a fractional package serving (0.5 package) with half the package weight', async () => {
    const user = await newUser();
    const packageGrams = 500;
    const servingCount = 0.5;
    const loggedAmount = packageGrams * servingCount;
    const createdEntry = await http(app)
      .post('/v1/diary/entries')
      .set(as(user))
      .send(
        entry({
          date: '2026-12-08',
          meal: 'snack',
          foodSource: 'off',
          foodRef: '3229820019307',
          name: "Flocons d'avoine",
          amount: loggedAmount,
          amountUnit: 'g',
          servingUnit: 'package',
          servingCount,
          nutrients: {
            energyKcal: (362 * loggedAmount) / 100,
            protein: (11 * loggedAmount) / 100,
            carbohydrate: (58 * loggedAmount) / 100,
            fat: (7.1 * loggedAmount) / 100,
          },
          source: 'barcode',
        }),
      );
    expect(createdEntry.status).toBe(201);
    const parsed = DiaryEntry.parse(createdEntry.body);
    expect(parsed).toMatchObject({
      amount: 250,
      amountUnit: 'g',
      servingUnit: 'package',
      servingCount: 0.5,
      nutrients: { energyKcal: 905, protein: 27.5, carbohydrate: 145, fat: 17.75 },
    });

    const day = DiaryDay.parse((await http(app).get('/v1/diary/days/2026-12-08').set(as(user))).body);
    expect(day.entries).toEqual([parsed]);
    const recents = DiaryRecentList.parse((await http(app).get('/v1/diary/recents').set(as(user))).body);
    expect(recents.items).toEqual([
      expect.objectContaining({
        foodSource: 'off',
        foodRef: '3229820019307',
        amount: 250,
        servingUnit: 'package',
        servingCount: 0.5,
      }),
    ]);
  });

  it('filters GET /v1/diary/recents by foodSource and foodRef beyond the top 20 and validates inputs', async () => {
    const user = await newUser();
    const post = async (body: object) => {
      const res = await http(app).post('/v1/diary/entries').set(as(user)).send(body);
      expect(res.status).toBe(201);
      return DiaryEntry.parse(res.body);
    };

    // Never logged yet -> empty list.
    const empty = DiaryRecentList.parse(
      (await http(app).get('/v1/diary/recents?foodSource=off&foodRef=3229820019307').set(as(user))).body,
    );
    expect(empty.items).toEqual([]);

    // Log target food twice: the newer entry must win.
    await post(
      entry({
        date: '2026-12-07',
        foodSource: 'off',
        foodRef: '3229820019307',
        name: "Flocons d'avoine",
        amount: 60,
        amountUnit: 'g',
        servingUnit: 'portion',
        servingCount: 1,
      }),
    );
    await post(
      entry({
        date: '2026-12-06',
        foodSource: 'off',
        foodRef: '3229820019307',
        name: "Flocons d'avoine",
        amount: 250,
        amountUnit: 'g',
        servingUnit: 'package',
        servingCount: 0.5,
      }),
    );

    // Log 22 other distinct foods so the target drops out of the default 20-item recents list.
    for (let i = 1; i <= 22; i++) {
      await post(
        entry({
          date: '2026-12-08',
          foodSource: 'bls',
          foodRef: `B${String(100000 + i)}`,
          name: `Other food ${i}`,
          amount: 100,
          amountUnit: 'g',
        }),
      );
    }

    const defaultRecents = DiaryRecentList.parse((await http(app).get('/v1/diary/recents').set(as(user))).body);
    expect(defaultRecents.items).toHaveLength(20);
    expect(defaultRecents.items.some((item) => item.foodRef === '3229820019307')).toBe(false);

    const filtered = DiaryRecentList.parse(
      (await http(app).get('/v1/diary/recents?foodSource=off&foodRef=3229820019307').set(as(user))).body,
    );
    expect(filtered.items).toEqual([
      expect.objectContaining({
        foodSource: 'off',
        foodRef: '3229820019307',
        amount: 250,
        amountUnit: 'g',
        servingUnit: 'package',
        servingCount: 0.5,
        lastDate: '2026-12-06',
      }),
    ]);

    // Supplying only one of foodSource / foodRef returns 400 bad_request.
    for (const query of ['?foodSource=off', '?foodRef=3229820019307']) {
      const bad = await http(app).get(`/v1/diary/recents${query}`).set(as(user));
      expect(bad.status).toBe(400);
      expect(bad.body).toMatchObject({ code: 'bad_request' });
    }

    // Without health_data consent -> 403 consent_required.
    const noConsentUser = await newUser(false);
    const forbidden = await http(app)
      .get('/v1/diary/recents?foodSource=off&foodRef=3229820019307')
      .set(as(noConsentUser));
    expect(forbidden.status).toBe(403);
    expect(forbidden.body).toMatchObject({ code: 'consent_required' });
  });
});
