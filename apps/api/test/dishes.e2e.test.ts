// Recipes and dishes (task 3.9) against the LOCAL Supabase stack: recipe CRUD with computed totals, cooking a recipe
// into a dish with its own snapshot, adjusting a dish, logging portions (fraction, servings, grams) and the rest,
// leftovers, saving a dish as a recipe, the health-data consent, the offline path through the sync push, and both
// entities private to their owner.
import { randomUUID } from 'node:crypto';

import {
  consentVersions,
  DiaryDay,
  Dish,
  DishList,
  DishPortionResult,
  DishToRecipeResult,
  Recipe,
  type RecipeData,
  RecipeList,
  SyncPullResponse,
  SyncPushResponse,
  SyncSnapshotResponse,
} from '@enduva/contracts';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type * as z from 'zod';

import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: dish e2e tests need `db:start` + `db:reset`');

const chili: z.input<typeof RecipeData> = {
  name: 'Chili',
  ingredients: [
    {
      foodSource: 'bls',
      foodRef: 'U010000',
      name: 'Rinderhack',
      amount: 500,
      amountUnit: 'g',
      nutrients: { energyKcal: 1250, protein: 100, fat: 90 },
    },
    {
      foodSource: null,
      foodRef: null,
      name: 'Bohnen',
      amount: 400,
      amountUnit: 'g',
      nutrients: { energyKcal: 350, protein: 24 },
    },
  ],
  servings: 4,
  totalGrams: 1600,
};

describe.skipIf(auth === undefined)('recipes and dishes API (e2e, local Supabase)', () => {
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
  async function newRecipe(user: Session, data: object = chili): Promise<Recipe> {
    const res = await http(app).post('/v1/recipes').set(as(user)).send(data);
    expect(res.status).toBe(201);
    return Recipe.parse(res.body);
  }
  async function cook(user: Session, recipe: Recipe, body: object = { cookedOn: '2026-12-13' }): Promise<Dish> {
    const res = await http(app).post(`/v1/recipes/${recipe.id}/dishes`).set(as(user)).send(body);
    expect(res.status).toBe(201);
    return Dish.parse(res.body);
  }
  const eat = (user: Session, dish: { id: string }, body: object) =>
    http(app).post(`/v1/dishes/${dish.id}/portions`).set(as(user)).send(body);
  const rest = (user: Session, dish: { id: string }, body: object = { date: '2026-12-13', meal: 'lunch' }) =>
    http(app).post(`/v1/dishes/${dish.id}/rest`).set(as(user)).send(body);
  /** A device of task 3.9 or later: it reads and writes the dish link (`X-Enduva-Sync-Features`). */
  const dishes = { 'x-enduva-sync-features': 'dishes' };
  const upsert = (entity: string, entityId: string, payload: object, baseVersion?: number) => ({
    mutationId: randomUUID(),
    entity,
    entityId,
    op: 'upsert',
    payload,
    ...(baseVersion !== undefined && { baseVersion }),
  });
  const without = (record: object, keys: readonly string[]) =>
    Object.fromEntries(Object.entries(record).filter(([key]) => !keys.includes(key)));
  const push = async (user: Session, mutations: object[], headers: Record<string, string> = dishes) =>
    SyncPushResponse.parse((await http(app).post('/v1/sync/push').set(as(user)).set(headers).send({ mutations })).body)
      .results;

  it('keeps recipes with computed totals, without needing the health-data consent', async () => {
    const user = await newUser(false);
    const recipe = await newRecipe(user);
    expect(recipe).toMatchObject({ version: 1, name: 'Chili', servings: 4, totalGrams: 1600 });
    expect(recipe.nutrients).toMatchObject({ energyKcal: 1600, protein: 124, fat: 90, salt: null });

    const path = `/v1/recipes/${recipe.id}`;
    const renamed = await http(app)
      .put(path)
      .set(as(user))
      .set('if-match', '"1"')
      .send({ ...chili, name: 'Chili sin carne' });
    expect(renamed.body).toMatchObject({ version: 2, name: 'Chili sin carne' });
    const list = RecipeList.parse((await http(app).get('/v1/recipes').set(as(user))).body);
    expect(list.items.map((r) => r.id)).toEqual([recipe.id]);
    expect(
      (
        await http(app)
          .post('/v1/recipes')
          .set(as(user))
          .send({ ...chili, ingredients: [] })
      ).status,
    ).toBe(400);

    // A dish is health data: cooking needs the consent.
    const res = await http(app).post(`/v1/recipes/${recipe.id}/dishes`).set(as(user)).send({ cookedOn: '2026-12-13' });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'consent_required' });
    expect((await http(app).get('/v1/diary/leftovers').set(as(user))).status).toBe(403);
  });

  it('cooks a recipe into a dish whose snapshot later recipe edits leave alone', async () => {
    const user = await newUser();
    const recipe = await newRecipe(user);
    const dish = await cook(user, recipe, { cookedOn: '2026-12-13', totalGrams: 1500 });
    expect(dish).toMatchObject({
      recipeId: recipe.id,
      name: 'Chili',
      servings: 4,
      totalGrams: 1500,
      cookedOn: '2026-12-13',
      finished: false,
      remainingFraction: 1,
    });
    await http(app)
      .put(`/v1/recipes/${recipe.id}`)
      .set(as(user))
      .set('if-match', '"1"')
      .send({ ...chili, ingredients: [chili.ingredients[1]] });
    const again = Dish.parse((await http(app).get(`/v1/dishes/${dish.id}`).set(as(user))).body);
    expect(again.ingredients).toHaveLength(2);
    expect(again.nutrients.energyKcal).toBe(1600);
    const missing = await http(app)
      .post(`/v1/recipes/${randomUUID()}/dishes`)
      .set(as(user))
      .send({ cookedOn: '2026-12-13' });
    expect(missing.status).toBe(404);
  });

  it('logs portions as fraction, servings and grams, then the rest, and tracks the leftovers', async () => {
    const user = await newUser();
    const dish = await cook(user, await newRecipe(user));

    const quarter = await eat(user, dish, { date: '2026-12-13', meal: 'dinner', fraction: 0.25 });
    expect(quarter.status).toBe(201);
    const first = DishPortionResult.parse(quarter.body);
    expect(first.entry).toMatchObject({
      date: '2026-12-13',
      meal: 'dinner',
      name: 'Chili',
      dishId: dish.id,
      dishFraction: 0.25,
      amount: 400,
      amountUnit: 'g',
      servingUnit: 'portion',
      servingCount: 1,
      foodSource: null,
    });
    expect(first.entry.nutrients).toMatchObject({ energyKcal: 400, protein: 31, fat: 22.5 });
    expect(first.dish.remainingFraction).toBe(0.75);

    const serving = DishPortionResult.parse(
      (await eat(user, dish, { date: '2026-12-13', meal: 'dinner', servings: 1 })).body,
    );
    expect(serving.entry.dishFraction).toBe(0.25);
    const grams = DishPortionResult.parse(
      (await eat(user, dish, { date: '2026-12-14', meal: 'lunch', grams: 400 })).body,
    );
    expect(grams.dish.remainingFraction).toBe(0.25);

    // Exactly one way to give the portion; never more than is left.
    expect((await eat(user, dish, { date: '2026-12-14', meal: 'lunch', fraction: 0.1, grams: 10 })).status).toBe(400);
    const tooMuch = await eat(user, dish, { date: '2026-12-14', meal: 'lunch', fraction: 0.5 });
    expect(tooMuch.status).toBe(409);
    expect(tooMuch.body).toMatchObject({ code: 'dish_portion_exceeds_remainder' });

    const leftovers = DishList.parse((await http(app).get('/v1/diary/leftovers').set(as(user))).body);
    expect(leftovers.items).toEqual([expect.objectContaining({ id: dish.id, remainingFraction: 0.25 })]);

    const rest = await http(app)
      .post(`/v1/dishes/${dish.id}/rest`)
      .set(as(user))
      .send({ date: '2026-12-15', meal: 'lunch' });
    expect(rest.status).toBe(201);
    const last = DishPortionResult.parse(rest.body);
    expect(last.entry).toMatchObject({ dishFraction: 0.25, nutrients: expect.objectContaining({ energyKcal: 400 }) });
    expect(last.dish.remainingFraction).toBe(0);
    expect(DishList.parse((await http(app).get('/v1/diary/leftovers').set(as(user))).body).items).toEqual([]);
    const restAgain = await http(app)
      .post(`/v1/dishes/${dish.id}/rest`)
      .set(as(user))
      .send({ date: '2026-12-15', meal: 'lunch' });
    expect(restAgain.status).toBe(409);

    // A deleted portion gives its share back; the day sums the snapshots like any entry.
    const del = await http(app).delete(`/v1/diary/entries/${last.entry.id}`).set(as(user)).set('if-match', '"1"');
    expect(del.status).toBe(204);
    const back = Dish.parse((await http(app).get(`/v1/dishes/${dish.id}`).set(as(user))).body);
    expect(back.remainingFraction).toBe(0.25);
    const day = DiaryDay.parse((await http(app).get('/v1/diary/days/2026-12-13').set(as(user))).body);
    expect(day.totals.energyKcal).toBe(800);
  });

  it('adjusts an ad hoc dish, finishes it, and saves its ingredients as a new or the linked recipe', async () => {
    const user = await newUser();
    const adHoc = {
      recipeId: null,
      name: 'Pfannengemüse',
      ingredients: [chili.ingredients[1]],
      servings: 2,
      totalGrams: null,
      cookedOn: '2026-12-13',
    };
    const res = await http(app).post('/v1/dishes').set(as(user)).send(adHoc);
    expect(res.status).toBe(201);
    const dish = Dish.parse(res.body);
    expect(dish).toMatchObject({ finished: false, remainingFraction: 1 });
    // Weight falls back to the raw ingredients: 200 g of 400 g is half.
    const half = DishPortionResult.parse(
      (await eat(user, dish, { date: '2026-12-13', meal: 'lunch', grams: 200 })).body,
    );
    expect(half.entry.dishFraction).toBe(0.5);

    const saved = await http(app)
      .post(`/v1/dishes/${dish.id}/recipe`)
      .set(as(user))
      .send({ target: 'new', name: 'Gemüsepfanne' });
    expect(saved.status).toBe(200);
    const { recipe, dish: linked } = DishToRecipeResult.parse(saved.body);
    expect(recipe).toMatchObject({ name: 'Gemüsepfanne', servings: 2, ingredients: adHoc.ingredients });
    expect(linked).toMatchObject({ recipeId: recipe.id, version: 2, remainingFraction: 0.5 });

    // Adjust while logging: add an ingredient, then save it back over the recipe, which keeps its name.
    const adjusted = await http(app)
      .put(`/v1/dishes/${dish.id}`)
      .set(as(user))
      .set('if-match', '"2"')
      .send({ ...adHoc, recipeId: recipe.id, ingredients: chili.ingredients });
    expect(adjusted.status).toBe(200);
    const back = DishToRecipeResult.parse(
      (await http(app).post(`/v1/dishes/${dish.id}/recipe`).set(as(user)).send({ target: 'linked' })).body,
    );
    expect(back.recipe).toMatchObject({ id: recipe.id, name: 'Gemüsepfanne', version: 2 });
    expect(back.recipe.ingredients).toHaveLength(2);

    const finished = await http(app)
      .put(`/v1/dishes/${dish.id}`)
      .set(as(user))
      .set('if-match', '"3"')
      .send({ ...adHoc, recipeId: recipe.id, finished: true });
    expect(finished.status).toBe(200);
    expect(DishList.parse((await http(app).get('/v1/diary/leftovers').set(as(user))).body).items).toEqual([]);
    expect((await eat(user, dish, { date: '2026-12-14', meal: 'lunch', fraction: 0.1 })).status).toBe(409);
    expect(DishList.parse((await http(app).get('/v1/dishes').set(as(user))).body).items).toHaveLength(1);

    const orphan = Dish.parse((await http(app).post('/v1/dishes').set(as(user)).send(adHoc)).body);
    const none = await http(app).post(`/v1/dishes/${orphan.id}/recipe`).set(as(user)).send({ target: 'linked' });
    expect(none.status).toBe(404);
  });

  it('syncs recipes and dishes offline, with portions logged as diary entries', async () => {
    const user = await newUser();
    const recipeId = randomUUID();
    const dishId = randomUUID();
    const entryId = randomUUID();
    const mutation = (entity: string, entityId: string, payload: object) => ({
      mutationId: randomUUID(),
      entity,
      entityId,
      op: 'upsert',
      payload,
    });
    const pushed = await http(app)
      .post('/v1/sync/push')
      .set(as(user))
      .set(dishes)
      .send({
        mutations: [
          mutation('recipe', recipeId, chili),
          mutation('dish', dishId, { ...chili, recipeId, cookedOn: '2026-12-13' }),
          mutation('diary_entry', entryId, {
            date: '2026-12-13',
            meal: 'dinner',
            name: 'Chili',
            nutrients: { energyKcal: 1200 },
            source: 'manual',
            dishId,
            dishFraction: 0.75,
          }),
          // A portion needs its share, and has no food.
          mutation('diary_entry', randomUUID(), {
            date: '2026-12-13',
            meal: 'dinner',
            nutrients: {},
            source: 'manual',
            dishId,
          }),
        ],
      });
    expect(pushed.status).toBe(200);
    const results = SyncPushResponse.parse(pushed.body).results;
    expect(results.map((r) => r.status)).toEqual(['applied', 'applied', 'applied', 'rejected']);
    expect(results[3]).toMatchObject({ reason: 'invalid_payload' });

    const leftovers = DishList.parse((await http(app).get('/v1/diary/leftovers').set(as(user))).body);
    expect(leftovers.items).toEqual([expect.objectContaining({ id: dishId, remainingFraction: 0.25 })]);
    const pulled = SyncPullResponse.parse(
      (await http(app).get('/v1/sync/pull').set(as(user)).set(dishes)).body,
    ).changes;
    expect(pulled.map((c) => c.entity).sort()).toEqual(['diary_entry', 'dish', 'recipe']);
    expect(pulled.find((c) => c.entity === 'diary_entry')?.data).toMatchObject({ dishId, dishFraction: 0.75 });
  });

  it('keeps diary records readable and editable for builds that predate dishes', async () => {
    const user = await newUser();
    const dish = await cook(user, await newRecipe(user));
    const portion = DishPortionResult.parse(
      (await eat(user, dish, { date: '2026-12-13', meal: 'lunch', fraction: 0.5 })).body,
    ).entry;
    const plainId = randomUUID();
    const plain = { date: '2026-12-13', meal: 'snack', name: 'Apfel', nutrients: { energyKcal: 52 }, source: 'manual' };
    // An installed build pushes entries without the dish keys, which it doesn't know.
    expect((await push(user, [upsert('diary_entry', plainId, plain)], {})).map((r) => r.status)).toEqual(['applied']);

    // Its decoder refuses unknown keys: records leave them out, on plain entries and on dish portions alike.
    const entryKeys = (records: readonly { entity: string; data: unknown }[]) =>
      records.filter((r) => r.entity === 'diary_entry').map((r) => Object.keys(r.data as object));
    const legacyPull = SyncPullResponse.parse((await http(app).get('/v1/sync/pull').set(as(user))).body).changes;
    const legacySnapshot = SyncSnapshotResponse.parse(
      (await http(app).get('/v1/sync/snapshot').set(as(user))).body,
    ).records;
    for (const keys of [...entryKeys(legacyPull), ...entryKeys(legacySnapshot)]) {
      expect(keys).toContain('nutrients');
      expect(keys).not.toContain('dishId');
      expect(keys).not.toContain('dishFraction');
    }
    expect(entryKeys(legacyPull)).toHaveLength(2);

    // An edit from such a build (another meal) keeps the portion's link and share.
    const { id, version } = portion;
    const legacyPayload = without(portion, ['id', 'version', 'dishId', 'dishFraction']);
    const edited = await push(user, [upsert('diary_entry', id, { ...legacyPayload, meal: 'dinner' }, version)], {});
    expect(edited[0]).toMatchObject({ status: 'applied' });
    expect(Object.keys(edited[0]?.record?.data ?? {})).not.toContain('dishId');
    const current = SyncPullResponse.parse(
      (await http(app).get('/v1/sync/pull').set(as(user)).set(dishes)).body,
    ).changes.find((c) => c.id === id);
    expect(current?.data).toMatchObject({ meal: 'dinner', dishId: dish.id, dishFraction: 0.5 });
    expect(Dish.parse((await http(app).get(`/v1/dishes/${dish.id}`).set(as(user))).body).remainingFraction).toBe(0.5);
  });

  it('leaves the dish link to the dish operations on the generic diary endpoints', async () => {
    const user = await newUser();
    const dish = await cook(user, await newRecipe(user));
    const linked = await http(app)
      .post('/v1/diary/entries')
      .set(as(user))
      .send({ date: '2026-12-13', meal: 'lunch', nutrients: {}, source: 'manual', dishId: dish.id, dishFraction: 1 });
    expect(linked.status).toBe(400);

    const portion = DishPortionResult.parse(
      (await eat(user, dish, { date: '2026-12-13', meal: 'lunch', fraction: 0.5 })).body,
    ).entry;
    const { id } = portion;
    const payload = without(portion, ['id', 'version']);
    // Another meal is fine; a new share or link is ignored, the remainder stays the dish operations' business.
    const moved = await http(app)
      .put(`/v1/diary/entries/${id}`)
      .set(as(user))
      .set('if-match', '"1"')
      .send({ ...payload, meal: 'dinner', dishFraction: 0.01 });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({ meal: 'dinner', dishId: dish.id, dishFraction: 0.5 });
    expect(Dish.parse((await http(app).get(`/v1/dishes/${dish.id}`).set(as(user))).body).remainingFraction).toBe(0.5);
  });

  it('logs exactly what is left: rounding takes the rest, more than the rest is refused', async () => {
    const user = await newUser();
    const pot = await cook(user, await newRecipe(user), { cookedOn: '2026-12-13', totalGrams: 50_000 });
    expect((await eat(user, pot, { date: '2026-12-13', meal: 'lunch', fraction: 0.75 })).status).toBe(201);
    // 12,700 g of the 12,500 g left is refused; 250 g short of the rest is a real remainder.
    expect((await eat(user, pot, { date: '2026-12-13', meal: 'lunch', grams: 12_700 })).status).toBe(409);
    const most = DishPortionResult.parse(
      (await eat(user, pot, { date: '2026-12-13', meal: 'lunch', grams: 12_250 })).body,
    );
    expect(most.dish.remainingFraction).toBe(0.005);
    expect(DishList.parse((await http(app).get('/v1/diary/leftovers').set(as(user))).body).items).toHaveLength(1);
    const last = DishPortionResult.parse((await rest(user, pot)).body);
    expect(last.entry).toMatchObject({ dishFraction: 0.005, amount: 250 });

    // Three thirds: the last takes the rounding crumb with it.
    const thirds = await cook(user, await newRecipe(user));
    for (let i = 0; i < 3; i += 1)
      expect((await eat(user, thirds, { date: '2026-12-13', meal: 'lunch', servings: 4 / 3 })).status).toBe(201);
    expect(Dish.parse((await http(app).get(`/v1/dishes/${thirds.id}`).set(as(user))).body).remainingFraction).toBe(0);

    // A portion and the rest at once: the dish's lock orders them, and together they never log more than the dish.
    const raced = await cook(user, await newRecipe(user));
    const results = await Promise.all([
      eat(user, raced, { date: '2026-12-13', meal: 'lunch', fraction: 0.5 }),
      rest(user, raced),
    ]);
    const logged = results.filter((r) => r.status === 201).map((r) => DishPortionResult.parse(r.body).entry);
    expect(results.every((r) => r.status === 201 || r.status === 409)).toBe(true);
    expect(logged.reduce((sum, e) => sum + (e.dishFraction ?? 0), 0)).toBe(1);
    expect(Dish.parse((await http(app).get(`/v1/dishes/${raced.id}`).set(as(user))).body).remainingFraction).toBe(0);
  });

  it('admits only batches a diary entry can hold in full', async () => {
    const user = await newUser();
    const ingredient = (energyKcal: number) => ({ ...chili.ingredients[1], nutrients: { energyKcal } });
    const atCap = await newRecipe(user, { ...chili, ingredients: [ingredient(50_000), ingredient(50_000)] });
    const whole = DishPortionResult.parse((await rest(user, await cook(user, atCap))).body);
    expect(whole.entry.nutrients.energyKcal).toBe(100_000);
    const over = { ...chili, ingredients: [ingredient(70_000), ingredient(70_000)] };
    expect((await http(app).post('/v1/recipes').set(as(user)).send(over)).status).toBe(400);
    expect(
      (
        await http(app)
          .post('/v1/dishes')
          .set(as(user))
          .send({ ...over, cookedOn: '2026-12-13' })
      ).status,
    ).toBe(400);
  });

  it("keeps recipes and dishes private: another user can't read, cook, eat, change or delete them", async () => {
    const owner = await newUser();
    const other = await newUser();
    const recipe = await newRecipe(owner);
    const dish = await cook(owner, recipe);

    for (const path of [`/v1/recipes/${recipe.id}`, `/v1/dishes/${dish.id}`])
      expect((await http(app).get(path).set(as(other))).status).toBe(404);
    expect(RecipeList.parse((await http(app).get('/v1/recipes').set(as(other))).body).items).toEqual([]);
    expect(DishList.parse((await http(app).get('/v1/dishes').set(as(other))).body).items).toEqual([]);
    expect(DishList.parse((await http(app).get('/v1/diary/leftovers').set(as(other))).body).items).toEqual([]);
    const cooked = await http(app)
      .post(`/v1/recipes/${recipe.id}/dishes`)
      .set(as(other))
      .send({ cookedOn: '2026-12-13' });
    expect(cooked.status).toBe(404);
    expect((await eat(other, dish, { date: '2026-12-13', meal: 'lunch', fraction: 0.5 })).status).toBe(404);
    const rest = await http(app)
      .post(`/v1/dishes/${dish.id}/rest`)
      .set(as(other))
      .send({ date: '2026-12-13', meal: 'lunch' });
    expect(rest.status).toBe(404);
    const save = await http(app).post(`/v1/dishes/${dish.id}/recipe`).set(as(other)).send({ target: 'new' });
    expect(save.status).toBe(404);
    const put = await http(app).put(`/v1/recipes/${recipe.id}`).set(as(other)).set('if-match', '"1"').send(chili);
    expect(put.status).toBe(404);
    expect((await http(app).delete(`/v1/dishes/${dish.id}`).set(as(other)).set('if-match', '"1"')).status).toBe(404);

    // Links into another account are refused, through the sync push and REST alike.
    const foreignPortion = { date: '2026-12-13', meal: 'lunch', nutrients: {}, source: 'manual', dishId: dish.id };
    const foreignDish = { ...chili, recipeId: recipe.id, cookedOn: '2026-12-13' };
    const pushed = await push(other, [
      upsert('diary_entry', randomUUID(), { ...foreignPortion, dishFraction: 1 }),
      upsert('dish', randomUUID(), foreignDish),
    ]);
    expect(pushed.map((r) => [r.status, r.reason])).toEqual([
      ['rejected', 'constraint_violation'],
      ['rejected', 'constraint_violation'],
    ]);
    expect((await http(app).post('/v1/dishes').set(as(other)).send(foreignDish)).status).toBe(400);
    const own = Dish.parse(
      (
        await http(app)
          .post('/v1/dishes')
          .set(as(other))
          .send({ ...foreignDish, recipeId: null })
      ).body,
    );
    const relinked = await http(app)
      .put(`/v1/dishes/${own.id}`)
      .set(as(other))
      .set('if-match', '"1"')
      .send(foreignDish);
    expect(relinked.status).toBe(400);
    const mine = Dish.parse((await http(app).get(`/v1/dishes/${dish.id}`).set(as(owner))).body);
    expect(mine.remainingFraction).toBe(1);

    // A link of one's own survives the deletion of its target: the dish keeps naming its deleted recipe.
    expect(
      (await http(app).delete(`/v1/recipes/${recipe.id}`).set(as(owner)).set('if-match', `"${recipe.version}"`)).status,
    ).toBe(204);
    const kept = await http(app)
      .put(`/v1/dishes/${dish.id}`)
      .set(as(owner))
      .set('if-match', '"1"')
      .send({ ...foreignDish, name: 'Chili, scharf' });
    expect(kept.status).toBe(200);
    expect(kept.body).toMatchObject({ recipeId: recipe.id, name: 'Chili, scharf' });
  });
});
