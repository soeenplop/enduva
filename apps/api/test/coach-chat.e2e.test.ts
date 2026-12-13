// The coach chat (#86) against the LOCAL Supabase stack, with a scripted model that calls tools: writes apply at once
// with a card, undo restores exactly the coach's change, refuses after a later edit and works in reverse order, every
// tool is scoped to the user (cross-tenant), a failed turn (provider or tool) saves nothing but its usage and never
// shows the error to the model, nutrition turns stay out of the prompt without the nutrition consent, and deleting
// the history removes the thread.
import {
  type ConsentPurpose,
  consentVersions,
  CoachCard,
  CoachReply,
  CoachThread,
  DiaryDay,
  Recipe,
} from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { NUTRITION_TOOLS } from '../src/ai/coach/nutrition-tools.js';
import { COACH_TOOLS } from '../src/ai/coach/turn.js';

import { fixtureModels } from './ai-fixtures.js';
import { type CoachStep, scriptedCoachModel } from './coach-model.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: coach chat e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const DAY = '2026-12-13';

const coach = scriptedCoachModel();
const { model, seen } = coach;

describe.skipIf(auth === undefined)('coach chat (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  /** Instances to send messages through in turn, so the per-IP throttle (10 a minute) doesn't decide. */
  let senders: NestExpressApplication[] = [];
  let sent = 0;
  let admin: Database;
  const users: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    const env = testEnv({
      DATABASE_URL: LOCAL_POOLER_URL,
      AUTH_ISSUER: auth.issuer,
      PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
      AI_DAILY_QUOTA: '50',
    });
    senders = await Promise.all([1, 2, 3, 4].map(() => createTestApp(env, { models: fixtureModels(model) })));
    app = senders[0]!;
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
  });

  afterAll(async () => {
    await Promise.all(senders.map((s) => s.close()));
    await admin?.$client.end();
    await Promise.allSettled(users.map((userId) => deleteUser(auth!, userId)));
  });

  beforeEach(() => {
    coach.script = [];
    seen.length = 0;
  });

  const as = (user: Session) => ({ authorization: `Bearer ${user.accessToken}` });
  async function newUser(...purposes: ConsentPurpose[]): Promise<Session> {
    const session = await createUser(auth!);
    users.push(session.userId);
    for (const purpose of purposes) {
      const body = { granted: true, consentVersion: consentVersions[purpose], source: 'web' };
      expect((await http(app).put(`/v1/me/consents/${purpose}`).set(as(session)).send(body)).status).toBe(200);
    }
    return session;
  }
  const full = () => newUser('health_data', 'ai_coach', 'ai_nutrition');
  const post = (user: Session, body: object) =>
    http(senders[sent++ % senders.length]!)
      .post('/v1/ai/coach/messages')
      .set(as(user))
      .send(body);
  async function send(user: Session, text: string, steps: CoachStep[]): Promise<CoachReply> {
    coach.script = steps;
    const res = await post(user, { text });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(coach.script).toEqual([]);
    return CoachReply.parse(res.body);
  }
  const thread = async (user: Session) =>
    CoachThread.parse((await http(app).get('/v1/ai/coach/messages').set(as(user))).body);
  const undo = (user: Session, id: string) => http(app).post(`/v1/ai/coach/changes/${id}/undo`).set(as(user));
  const day = async (user: Session) =>
    DiaryDay.parse((await http(app).get(`/v1/diary/days/${DAY}`).set(as(user))).body);
  const calls = async (user: Session) =>
    (await admin.execute(sql`select count(*)::int as n from app.ai_usage where user_id = ${user.userId}`)).rows[0]!
      .n as number;

  const logPorridge: CoachStep = {
    tool: 'log_estimate',
    input: () => ({
      date: DAY,
      meal: 'breakfast',
      name: 'Porridge',
      amount: 300,
      estimate: { energyKcal: 350, protein: 12, carbohydrate: 55, fat: 8 },
    }),
  };

  it('logs to the diary at once with a meal card, and undoes exactly that change', async () => {
    const user = await full();
    const { message, reply } = await send(user, 'Log my porridge', [logPorridge, { text: 'Logged.' }]);
    expect(message).toMatchObject({ role: 'user', text: 'Log my porridge', cards: [] });
    expect(reply).toMatchObject({ role: 'assistant', text: 'Logged.' });
    const [card] = reply.cards;
    expect(card).toMatchObject({
      kind: 'meal',
      action: 'created',
      meal: { date: DAY, meal: 'breakfast', totals: { energyKcal: 350, protein: 12 } },
    });
    expect(card!.meal!.items).toMatchObject([{ name: 'Porridge', changed: true, removed: false }]);
    // The tool result reached the model, and each model call is one usage row.
    expect(seen[1]!.results).toHaveLength(1);
    expect(await calls(user)).toBe(2);

    const entries = (await day(user)).entries;
    expect(entries).toMatchObject([{ name: 'Porridge', source: 'ai_text' }]);
    expect((await thread(user)).messages.map((m) => m.cards.length)).toEqual([0, 1]);

    const undone = CoachCard.parse((await undo(user, card!.id)).body);
    expect(undone.undoneAt).toBeDefined();
    expect((await day(user)).entries).toEqual([]);
    // Idempotent, and the thread shows it undone.
    expect(CoachCard.parse((await undo(user, card!.id)).body).undoneAt).toBe(undone.undoneAt);
    expect((await thread(user)).messages[1]!.cards[0]!.undoneAt).toBe(undone.undoneAt);
  });

  it('refuses an undo once the object was changed since, and restores a change and a delete', async () => {
    const user = await full();
    const first = await send(user, 'Log porridge', [logPorridge, { text: 'Done.' }]);
    const [entry] = (await day(user)).entries;
    // A later change by the coach: the first change's undo now conflicts, the later one's doesn't.
    const second = await send(user, 'Make it 450 g', [
      { tool: 'update_diary_entry', input: () => ({ id: entry!.id, amount: 450 }) },
      { text: 'Changed.' },
    ]);
    expect(second.reply.cards[0]!.meal!.totals.energyKcal).toBe(525);
    expect((await undo(user, first.reply.cards[0]!.id)).body).toMatchObject({ code: 'coach_change_conflict' });
    expect((await undo(user, second.reply.cards[0]!.id)).status).toBe(200);
    expect((await day(user)).entries).toMatchObject([{ amount: 300, nutrients: { energyKcal: 350 } }]);

    const removed = await send(user, 'Remove it', [
      { tool: 'delete_diary_entry', input: () => ({ id: entry!.id }) },
      { text: 'Removed.' },
    ]);
    expect(removed.reply.cards[0]).toMatchObject({ action: 'deleted', meal: { items: [{ removed: true }] } });
    expect((await day(user)).entries).toEqual([]);
    expect((await undo(user, removed.reply.cards[0]!.id)).status).toBe(200);
    const [restored] = (await day(user)).entries;
    expect(restored).toMatchObject({ id: entry!.id, amount: 300 });

    // An edit by the user since the coach's change also refuses its undo.
    const edited = await send(user, 'Log porridge again', [logPorridge, { text: 'Done.' }]);
    const created = (await day(user)).entries.find((e) => e.id !== entry!.id)!;
    const { id: _id, version, ...data } = created;
    const put = await http(app)
      .put(`/v1/diary/entries/${created.id}`)
      .set({ ...as(user), 'if-match': `"${version}"` })
      .send({ ...data, meal: 'snack' });
    expect(put.status).toBe(200);
    expect((await undo(user, edited.reply.cards[0]!.id)).body).toMatchObject({ code: 'coach_change_conflict' });
  });

  it('undoes changes in reverse order: the newer first, then the older', async () => {
    const user = await full();
    const first = await send(user, 'Log porridge', [logPorridge, { text: 'Done.' }]);
    const [entry] = (await day(user)).entries;
    const second = await send(user, 'Make it 450 g', [
      { tool: 'update_diary_entry', input: () => ({ id: entry!.id, amount: 450 }) },
      { text: 'Changed.' },
    ]);
    expect((await undo(user, first.reply.cards[0]!.id)).body).toMatchObject({ code: 'coach_change_conflict' });
    expect((await undo(user, second.reply.cards[0]!.id)).status).toBe(200);
    expect((await undo(user, first.reply.cards[0]!.id)).status).toBe(200);
    expect((await day(user)).entries).toEqual([]);
  });

  it('refuses to restore a portion when the rest of the dish was eaten since', async () => {
    const user = await full();
    const { reply } = await send(user, 'I cooked rice, log half for lunch', [
      {
        tool: 'create_dish',
        input: () => ({
          name: 'Rice',
          cookedOn: DAY,
          ingredients: [
            { name: 'Rice', amount: 400, estimate: { energyKcal: 1400, protein: null, carbohydrate: null, fat: null } },
          ],
        }),
      },
      {
        tool: 'log_dish_portion',
        input: (dish) => ({ dishId: (dish as { dishId: string }).dishId, date: DAY, meal: 'lunch', fraction: 0.5 }),
      },
      { text: 'Done.' },
    ]);
    const dishId = reply.cards[0]!.dish!.dishId;
    const portion = (await day(user)).entries[0]!;
    const removed = await send(user, 'Remove the rice', [
      { tool: 'delete_diary_entry', input: () => ({ id: portion.id }) },
      { text: 'Removed.' },
    ]);
    // The user eats all that is left now, then tries to bring the removed half back.
    const rest = await http(app).post(`/v1/dishes/${dishId}/rest`).set(as(user)).send({ date: DAY, meal: 'dinner' });
    expect(rest.status, JSON.stringify(rest.body)).toBe(201);
    expect((await undo(user, removed.reply.cards[0]!.id)).body).toMatchObject({ code: 'coach_change_conflict' });
    expect((await day(user)).entries.map((e) => e.meal)).toEqual(['dinner']);
  });

  it('keeps nutrition turns out of the prompt once the nutrition consent is withdrawn', async () => {
    const user = await full();
    await send(user, 'Log my porridge', [logPorridge, { text: 'Logged your porridge.' }]);
    const withdraw = await http(app)
      .put('/v1/me/consents/ai_nutrition')
      .set(as(user))
      .send({ granted: false, source: 'web' });
    expect(withdraw.status).toBe(200);
    const start = seen.length;
    await send(user, 'How was my week?', [{ text: 'Fine.' }]);
    expect(seen[start]!.tools).not.toContain('get_diary_day');
    expect(seen[start]!.prompt).not.toMatch(/porridge/i);
    expect(seen[start]!.prompt).toContain('How was my week?');
  });

  it('fails the turn at an unexpected tool error, before the model sees it', async () => {
    const user = await full();
    const tool = NUTRITION_TOOLS.find((t) => t.name === 'get_diary_day')!;
    const spy = vi.spyOn(tool, 'run').mockRejectedValueOnce(new Error('select secret from somewhere'));
    try {
      coach.script = [logPorridge, { tool: 'get_diary_day', input: () => ({ date: DAY }) }, { text: 'Never sent.' }];
      const res = await post(user, { text: 'Log porridge and show my day' });
      expect(res.status).toBe(500);
      // No third model call: the error never reached the model.
      expect(coach.script).toHaveLength(1);
      expect(seen.map((s) => s.prompt).join()).not.toContain('secret');
      expect((await day(user)).entries).toEqual([]);
      expect((await thread(user)).messages).toEqual([]);
      expect(await calls(user)).toBe(2);
    } finally {
      spy.mockRestore();
    }
  });

  it('cooks a recipe with a changed ingredient and logs a share of the dish', async () => {
    const user = await full();
    const recipe = Recipe.parse(
      (
        await http(app)
          .post('/v1/recipes')
          .set(as(user))
          .send({
            name: 'Chili',
            ingredients: [
              {
                foodSource: null,
                foodRef: null,
                name: 'Beef',
                amount: 500,
                amountUnit: 'g',
                nutrients: { energyKcal: 1250 },
              },
              {
                foodSource: null,
                foodRef: null,
                name: 'Beans',
                amount: 400,
                amountUnit: 'g',
                nutrients: { energyKcal: 350 },
              },
            ],
            servings: 4,
            totalGrams: null,
          })
      ).body,
    );
    const { reply } = await send(user, 'I cooked chili with 600 g beef, log ¾ for dinner', [
      { tool: 'list_recipes', input: () => ({ query: 'chili' }) },
      {
        tool: 'cook_recipe',
        input: () => ({
          recipeId: recipe.id,
          cookedOn: DAY,
          ingredients: [{ existing: 0, amount: 600 }, { existing: 1 }],
        }),
      },
      {
        tool: 'log_dish_portion',
        input: (dish) => ({ dishId: (dish as { dishId: string }).dishId, date: DAY, meal: 'dinner', fraction: 0.75 }),
      },
      { text: 'Cooked and logged.' },
    ]);
    expect(reply.cards.map((c) => [c.kind, c.action])).toEqual([
      ['dish', 'created'],
      ['meal', 'created'],
    ]);
    expect(reply.cards[0]!.dish).toMatchObject({
      name: 'Chili',
      nutrients: { energyKcal: 1850 },
      remainingFraction: 1,
    });
    expect(reply.cards[1]!.meal!.totals.energyKcal).toBe(1387.5);
    // Undoing the dish while a portion eats from it still works: the portion keeps its snapshot.
    expect((await undo(user, reply.cards[1]!.id)).status).toBe(200);
    expect((await undo(user, reply.cards[0]!.id)).status).toBe(200);
    expect((await http(app).get('/v1/dishes').set(as(user))).body.items).toEqual([]);
  });

  it('scopes every tool to the user: another account’s rows are not found, and its changes not undoable', async () => {
    const owner = await full();
    const other = await full();
    const ownerTurn = await send(owner, 'Log porridge', [logPorridge, { text: 'Done.' }]);
    const [entry] = (await day(owner)).entries;

    const start = seen.length;
    const { reply } = await send(other, 'Change that entry', [
      { tool: 'update_diary_entry', input: () => ({ id: entry!.id, amount: 1000 }) },
      { tool: 'delete_diary_entry', input: () => ({ id: entry!.id }) },
      { tool: 'get_diary_day', input: () => ({ date: DAY }) },
      { text: 'Nothing found.' },
    ]);
    expect(reply.cards).toEqual([]);
    expect(seen[start + 1]!.results.at(-1)).toMatchObject({ value: { error: 'No such diary entry' } });
    expect(seen[start + 3]!.results.at(-1)).toMatchObject({ value: { entries: [] } });
    expect((await day(owner)).entries).toMatchObject([{ id: entry!.id, amount: 300 }]);
    expect((await undo(other, ownerTurn.reply.cards[0]!.id)).body).toMatchObject({ code: 'not_found' });
    expect((await thread(other)).messages.map((m) => m.text)).toEqual(['Change that entry', 'Nothing found.']);
  });

  it('offers the nutrition tools only with the AI nutrition consent', async () => {
    const user = await newUser('health_data', 'ai_coach');
    await send(user, 'Hi', [{ text: 'Hello!' }]);
    expect(seen[0]!.tools).toEqual(COACH_TOOLS.filter((t) => t.consent === undefined).map((t) => t.name));
    expect(seen[0]!.tools).not.toContain('get_diary_day');
    expect((await thread(user)).nutrition).toBe(false);
    const nutrition = await full();
    await send(nutrition, 'Hi', [{ text: 'Hello!' }]);
    expect(seen[1]!.tools).toContain('log_food');
  });

  it('saves nothing of a failed turn but the usage of its calls', async () => {
    const user = await full();
    coach.script = [logPorridge, { fail: true }];
    const res = await post(user, { text: 'Log porridge' });
    expect(res.status).toBe(500);
    expect((await day(user)).entries).toEqual([]);
    expect((await thread(user)).messages).toEqual([]);
    expect(await calls(user)).toBe(2);
  });

  it('needs the consents and valid input, and deletes the history but not the diary', async () => {
    const none = await newUser();
    const health = await newUser('health_data');
    const user = await full();
    expect((await post(none, { text: 'Hi' })).body).toMatchObject({ code: 'consent_required' });
    expect((await post(health, { text: 'Hi' })).body).toMatchObject({ code: 'ai_consent_required' });
    expect((await thread(health)).availability).toBe('ai_consent_required');
    expect((await post(user, { text: ' ' })).body).toMatchObject({ code: 'bad_request' });
    expect((await post(user, { text: 'x'.repeat(2001) })).body).toMatchObject({ code: 'bad_request' });

    const { reply } = await send(user, 'Log porridge', [logPorridge, { text: 'Done.' }]);
    expect((await http(app).delete('/v1/ai/coach/messages').set(as(user))).status).toBe(204);
    expect((await thread(user)).messages).toEqual([]);
    expect((await undo(user, reply.cards[0]!.id)).body).toMatchObject({ code: 'not_found' });
    expect((await day(user)).entries).toHaveLength(1);
  });
});
