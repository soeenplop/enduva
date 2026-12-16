// Combining logged foods into a dish afterwards (#675) against the LOCAL Supabase stack: the entries become a dish that
// one entry eats whole, in one transaction, so the day's totals stay the same; stale, foreign, mixed-day and
// non-combinable entries are refused and nothing changes. The dish title suggestion answers with the model's title
// only with both consents, and with a plain fallback title otherwise (no AI, no consent, invalid output).
import {
  CombineEntriesResult,
  type ConsentPurpose,
  consentVersions,
  DiaryDay,
  DiaryEntry,
  type DiaryEntryData,
  Dish,
  DishTitleSuggestion,
} from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { MockLanguageModelV4 } from 'ai/test';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type * as z from 'zod';

import { fixtureModels } from './ai-fixtures.js';
import {
  ADMIN_URL,
  API_URL,
  localAuth,
  newUser as createUser,
  removeTestUser,
  type Session,
} from './local-supabase.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: dish combine e2e tests need `db:start` + `db:reset`');

const DAY = '2026-12-15';
const food = (overrides: Partial<z.input<typeof DiaryEntryData>>): z.input<typeof DiaryEntryData> => ({
  date: DAY,
  meal: 'breakfast',
  foodSource: 'bls',
  foodRef: 'C133000',
  name: 'Haferflocken',
  amount: 60,
  amountUnit: 'g',
  servingUnit: null,
  servingCount: null,
  nutrients: { energyKcal: 222.6, protein: 8.07, fat: 4.2 },
  source: 'manual',
  ...overrides,
});
const MILK = food({
  foodSource: 'off',
  foodRef: '4000400000000',
  name: 'Milch',
  amount: 200,
  amountUnit: 'ml',
  nutrients: { energyKcal: 128, protein: 6.8, fat: 7 },
});
const BANANA = food({
  foodSource: null,
  foodRef: null,
  name: 'Banane',
  amount: 120,
  nutrients: { energyKcal: 106.8, protein: 1.38, fat: null },
});

/** How the fixture model answers: a title, or no JSON (invalid structured output). */
let mode: 'valid' | 'invalid' = 'valid';

describe.skipIf(auth === undefined)('combining entries into a dish (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let unconfigured: NestExpressApplication;
  let admin: Database;
  const prompts: string[] = [];
  const created: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    const env = testEnv({ DATABASE_URL: API_URL, AUTH_ISSUER: auth.issuer });
    const model = new MockLanguageModelV4({
      modelId: 'fixture-model',
      doGenerate: async (options) => {
        prompts.push(JSON.stringify(options.prompt));
        return {
          content: [{ type: 'text', text: mode === 'invalid' ? 'no title' : '{"title":"„Haferbrei mit Banane“"}' }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: { total: 90, noCache: 90, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 8, text: 8, reasoning: 0 },
          },
          response: { modelId: 'fixture-model' },
          warnings: [],
        };
      },
    });
    app = await createTestApp(env, { models: fixtureModels(model) });
    unconfigured = await createTestApp(env);
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
  });

  afterAll(async () => {
    await Promise.all([app?.close(), unconfigured?.close(), admin?.$client.end()]);
    await Promise.allSettled(created.map((userId) => removeTestUser(auth!, userId)));
  });

  const as = (user: Session) => ({ authorization: `Bearer ${user.accessToken}` });
  async function newUser(...purposes: ConsentPurpose[]): Promise<Session> {
    const session = await createUser(auth!);
    created.push(session.userId);
    for (const purpose of purposes) {
      const body = { granted: true, consentVersion: consentVersions[purpose], source: 'web' };
      expect((await http(app).put(`/v1/me/consents/${purpose}`).set(as(session)).send(body)).status).toBe(200);
    }
    return session;
  }
  async function log(user: Session, entry: object): Promise<DiaryEntry> {
    const res = await http(app).post('/v1/diary/entries').set(as(user)).send(entry);
    expect(res.status).toBe(201);
    return DiaryEntry.parse(res.body);
  }
  async function day(user: Session, date = DAY): Promise<DiaryDay> {
    const res = await http(app).get(`/v1/diary/days/${date}`).set(as(user));
    expect(res.status).toBe(200);
    return DiaryDay.parse(res.body);
  }
  const ref = (entry: DiaryEntry) => ({ id: entry.id, version: entry.version });
  const combine = (user: Session, entries: DiaryEntry[], body: object = {}) =>
    http(app)
      .post('/v1/dishes/from-entries')
      .set(as(user))
      .send({ entries: entries.map(ref), name: 'Porridge', meal: 'breakfast', ...body });
  const suggest = (user: Session, names: string[], on = app) =>
    http(on).post('/v1/ai/nutrition/dish-titles').set(as(user)).send({ names });
  const usage = async (user: Session) =>
    (
      await admin.execute<{ n: number }>(
        sql`select count(*)::int as n from app.ai_usage where user_id = ${user.userId} and feature = 'dish_title'`,
      )
    ).rows[0]!.n;

  it('replaces the entries with one entry of the new dish and keeps the day’s totals', async () => {
    const user = await newUser('health_data');
    const oats = await log(user, food({}));
    const milk = await log(user, MILK);
    const banana = await log(user, BANANA);
    const coffee = await log(
      user,
      food({ name: 'Kaffee', foodRef: 'P100000', amount: 250, meal: 'snack', nutrients: { energyKcal: 5 } }),
    );
    const before = await day(user);

    const res = await combine(user, [oats, milk, banana], { name: 'Porridge mit Banane', meal: 'lunch' });
    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    const { dish, entry } = CombineEntriesResult.parse(res.body);
    expect(dish).toMatchObject({
      name: 'Porridge mit Banane',
      recipeId: null,
      cookedOn: DAY,
      servings: null,
      totalGrams: null,
      remainingFraction: 0,
    });
    expect(dish.ingredients.map((i) => [i.foodSource, i.foodRef, i.name, i.amount, i.amountUnit])).toEqual([
      ['bls', 'C133000', 'Haferflocken', 60, 'g'],
      ['off', '4000400000000', 'Milch', 200, 'ml'],
      [null, null, 'Banane', 120, 'g'],
    ]);
    expect(entry).toMatchObject({
      date: DAY,
      meal: 'lunch',
      name: 'Porridge mit Banane',
      dishId: dish.id,
      dishFraction: 1,
      amount: 380,
      amountUnit: 'g',
      foodSource: null,
    });

    const after = await day(user);
    for (const [key, value] of Object.entries(before.totals))
      if (value === null) expect(after.totals[key as keyof typeof after.totals]).toBeNull();
      else expect(after.totals[key as keyof typeof after.totals]).toBeCloseTo(value, 6);
    expect(after.totals.energyKcal).toBeCloseTo(462.4, 6);
    expect(after.entries.map((e) => e.id).sort()).toEqual([coffee.id, entry.id].sort());
    // The dish is eaten whole: no leftovers.
    const leftovers = await http(app).get('/v1/diary/leftovers').set(as(user));
    expect(leftovers.body.items).toEqual([]);
    expect(Dish.parse((await http(app).get(`/v1/dishes/${dish.id}`).set(as(user))).body).remainingFraction).toBe(0);
  });

  it('changes nothing for stale, missing, foreign, mixed-day or non-combinable entries', async () => {
    const user = await newUser('health_data');
    const other = await newUser('health_data');
    const oats = await log(user, food({}));
    const milk = await log(user, MILK);
    const before = await day(user);

    const edited = await http(app)
      .put(`/v1/diary/entries/${milk.id}`)
      .set(as(user))
      .set('If-Match', `"${milk.version}"`)
      .send({ ...MILK, amount: 250 });
    expect(edited.status).toBe(200);
    expect((await combine(user, [oats, milk])).body).toMatchObject({ code: 'precondition_failed' });
    const fresh = DiaryEntry.parse(edited.body);

    // Another account's entry is not found; neither account's diary changes.
    const foreign = await log(other, BANANA);
    expect((await combine(user, [oats, foreign])).status).toBe(404);
    expect((await combine(other, [oats, foreign])).status).toBe(404);

    const tomorrow = await log(user, food({ date: '2026-12-16' }));
    expect((await combine(user, [oats, tomorrow])).body).toMatchObject({ code: 'bad_request' });
    const quickAdd = await log(user, food({ foodSource: null, foodRef: null, amount: null, amountUnit: null }));
    expect((await combine(user, [oats, quickAdd])).body).toMatchObject({ code: 'bad_request' });
    expect((await combine(user, [oats])).body).toMatchObject({ code: 'bad_request' });
    expect((await combine(user, [oats, oats])).body).toMatchObject({ code: 'bad_request' });

    // A dish portion can't be combined again.
    const first = CombineEntriesResult.parse((await combine(user, [oats, fresh])).body);
    const extra = await log(user, BANANA);
    expect((await combine(user, [first.entry, extra])).body).toMatchObject({ code: 'bad_request' });
    expect((await day(user)).totals.energyKcal).toBeCloseTo((before.totals.energyKcal ?? 0) + 222.6 + 106.8, 6);
    expect((await day(other)).entries.map((e) => e.id)).toEqual([foreign.id]);
  });

  it('needs the health-data consent', async () => {
    const user = await newUser('health_data');
    const entries = [await log(user, food({})), await log(user, MILK)];
    const withdraw = { granted: false, source: 'web' };
    expect((await http(app).put('/v1/me/consents/health_data').set(as(user)).send(withdraw)).status).toBe(200);
    expect((await combine(user, entries)).body).toMatchObject({ code: 'consent_required' });
  });

  it('suggests the model’s title only with both consents, else the first food names', async () => {
    const names = ['Haferflocken', 'Milch', 'Banane'];
    const fallback = { title: 'Haferflocken & Milch +1', source: 'fallback' };

    const consenting = await newUser('health_data', 'ai_nutrition');
    const before = prompts.length;
    const res = await suggest(consenting, names);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(DishTitleSuggestion.parse(res.body)).toEqual({ title: 'Haferbrei mit Banane', source: 'ai' });
    expect(prompts.length - before).toBe(1);
    // Only the names are sent.
    expect(prompts.at(-1)).toContain('- Banane');
    expect(await usage(consenting)).toBe(1);

    // Without the AI nutrition consent, or with AI switched off: the fallback, and nothing is sent.
    const healthOnly = await newUser('health_data');
    expect((await suggest(healthOnly, names)).body).toEqual(fallback);
    expect((await suggest(consenting, names, unconfigured)).body).toEqual(fallback);
    expect(prompts.length - before).toBe(1);
    expect(await usage(healthOnly)).toBe(0);

    // Output that is invalid twice: the fallback, both calls charged.
    mode = 'invalid';
    try {
      expect((await suggest(consenting, names)).body).toEqual(fallback);
      expect(prompts.length - before).toBe(3);
      expect(await usage(consenting)).toBe(3);
    } finally {
      mode = 'valid';
    }

    expect((await suggest(consenting, [])).status).toBe(400);
  });
});
