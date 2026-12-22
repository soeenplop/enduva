// AI plan generation (task 4.2) against the LOCAL Supabase stack: it needs a provider, both consents and quota, saves a
// valid plan as an `ai` draft with its sessions, and saves nothing when the model's plans break the rules twice; each
// call counts towards the quota. Drafts (#695) stay out of every other read until accepted; discarding deletes them.
import { type ConsentPurpose, consentVersions, TrainingPlanDetail, TrainingPlanDraft } from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import { sql } from 'drizzle-orm';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { fixtureModels } from './ai-fixtures.js';
import {
  ADMIN_URL,
  API_URL,
  localAuth,
  newUser as createUser,
  removeTestUser,
  type Session,
} from './local-supabase.js';
import { answer, CHOICES } from './plan-generation-fixtures.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: plan generation e2e tests need `db:start` + `db:reset`');

const QUOTA = 3;

/** How the fixture model answers: a valid plan, or one with a load jump (valid JSON that breaks a rule). */
let mode: 'valid' | 'jump' = 'valid';

describe.skipIf(auth === undefined)('AI plan generation (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let unconfigured: NestExpressApplication;
  /** The draft tests' own instance: generations are throttled per IP and instance. */
  let drafting: NestExpressApplication;
  let admin: Database;
  let calls = 0;
  const users: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    const env = testEnv({
      DATABASE_URL: API_URL,
      AUTH_ISSUER: auth.issuer,
      AI_DAILY_QUOTA: String(QUOTA),
    });
    const model = new MockLanguageModelV4({
      modelId: 'fixture-model',
      doGenerate: async () => {
        calls++;
        const plan = mode === 'valid' ? answer('en') : answer('en', [1, 1.6, 1.6, 1]);
        return {
          content: [{ type: 'text', text: JSON.stringify(plan) }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: { total: 1400, noCache: 1400, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1600, text: 1600, reasoning: 0 },
          },
          response: { modelId: 'fixture-model' },
          warnings: [],
        };
      },
    });
    app = await createTestApp(env, { models: fixtureModels(model) });
    unconfigured = await createTestApp(env);
    drafting = await createTestApp(env, { models: fixtureModels(model) });
    admin = createDatabase({ connectionString: ADMIN_URL, max: 1 });
  });

  afterAll(async () => {
    await Promise.all([app?.close(), unconfigured?.close(), drafting?.close(), admin?.$client.end()]);
    await Promise.allSettled(users.map((userId) => removeTestUser(auth!, userId)));
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  async function newUser(...purposes: ConsentPurpose[]): Promise<Session> {
    const session = await createUser(auth!);
    users.push(session.userId);
    for (const purpose of purposes) {
      const body = { granted: true, consentVersion: consentVersions[purpose], source: 'web' };
      const res = await http(app).put(`/v1/me/consents/${purpose}`).set('authorization', bearer(session)).send(body);
      expect(res.status).toBe(200);
    }
    return session;
  }
  const generate = (user: Session, body: object = CHOICES, on = app) =>
    http(on).post('/v1/ai/plan-generations').set('authorization', bearer(user)).send(body);
  const plans = async (user: Session) =>
    (await http(app).get('/v1/plans').set('authorization', bearer(user))).body as { items: unknown[] };

  const get = (user: Session, path: string) => http(app).get(path).set('authorization', bearer(user));
  const generateDraft = (user: Session) => generate(user, CHOICES, drafting);
  const draft = async (user: Session) => TrainingPlanDraft.parse((await get(user, '/v1/plans/draft')).body).plan;

  it('saves a valid plan as an AI draft with its sessions', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const res = await generate(user);
    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    const plan = TrainingPlanDetail.parse(res.body);
    expect(plan).toMatchObject({
      name: 'Half Marathon Base',
      goal: 'First half marathon in April',
      focus: 'hybrid',
      status: 'draft',
      source: 'ai',
      startDate: '2027-01-04',
      endDate: '2027-01-31',
      aiPrompt: 'plan-generation@1',
      aiModel: 'fixture-model',
    });
    expect(plan.sessions).toHaveLength(32);
    expect(plan.sessions.filter((s) => s.kind === 'rest')).toHaveLength(12);
    expect(plan.sessions[0]).toMatchObject({
      date: '2027-01-04',
      kind: 'endurance',
      sport: 'run',
      status: 'planned',
      targets: { durationS: 2400, distanceM: 7000, zone: 2, workout: null },
    });
    const stored = await get(user, '/v1/plans/draft');
    expect(stored.status).toBe(200);
    expect(stored.headers['cache-control']).toBe('no-store');
    expect(stored.body).toEqual({ plan: res.body });
  });

  it('keeps a draft out of the plans, the calendar, the summary and the adaptation until it is accepted', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const plan = TrainingPlanDetail.parse((await generateDraft(user)).body);
    const calendar = `/v1/planned-sessions?from=${plan.startDate}&to=${plan.endDate}`;
    const planned = async () => (await get(user, `/v1/summaries/weekly?week=${plan.startDate}`)).body.training.plan;

    expect((await plans(user)).items).toEqual([]);
    expect((await get(user, `/v1/plans/${plan.id}`)).status).toBe(404);
    // The calendar, Today and the Watch's WorkoutKit schedule all read this list.
    expect((await get(user, calendar)).body).toEqual({ items: [] });
    expect((await get(user, `${calendar}&planId=${plan.id}`)).body).toEqual({ items: [] });
    expect((await get(user, `/v1/planned-sessions/${plan.sessions[0]!.id}`)).status).toBe(404);
    const removeSession = await http(app)
      .delete(`/v1/planned-sessions/${plan.sessions[0]!.id}`)
      .set('authorization', bearer(user));
    expect(removeSession.status).toBe(404);
    expect(await planned()).toBeNull();
    const adapt = await http(app).post(`/v1/plans/${plan.id}/adaptations`).set('authorization', bearer(user));
    expect(adapt.body).toMatchObject({ code: 'not_found' });
    const rename = await http(app).patch(`/v1/plans/${plan.id}`).set('authorization', bearer(user)).send({ name: 'x' });
    expect(rename.status).toBe(404);

    const accepted = await http(app).post(`/v1/plans/${plan.id}/accept`).set('authorization', bearer(user));
    expect(accepted.status).toBe(200);
    expect(accepted.headers['cache-control']).toBe('no-store');
    expect(TrainingPlanDetail.parse(accepted.body)).toMatchObject({ id: plan.id, status: 'active' });
    expect(accepted.body.sessions).toHaveLength(32);
    // Accepting again returns the plan as it is.
    const again = await http(app).post(`/v1/plans/${plan.id}/accept`).set('authorization', bearer(user));
    expect(again.body).toMatchObject({ id: plan.id, status: 'active' });
    expect(await draft(user)).toBeUndefined();
    expect((await plans(user)).items).toMatchObject([{ id: plan.id, status: 'active' }]);
    expect((await get(user, calendar)).body.items).toHaveLength(32);
    expect(await planned()).toMatchObject({ planned: 5 });
  });

  it('discards a draft, replaces it with the next one and serves no stale one', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const first = TrainingPlanDetail.parse((await generateDraft(user)).body);
    const second = TrainingPlanDetail.parse((await generateDraft(user)).body);
    expect(second.id).not.toBe(first.id);
    expect((await draft(user))?.id).toBe(second.id);
    expect((await http(app).post(`/v1/plans/${first.id}/accept`).set('authorization', bearer(user))).status).toBe(404);

    // A week-old draft is stale: not served, and removed by the next generation.
    await admin.execute(
      sql`update app.training_plans set created_at = now() - interval '7 days 1 minute' where id = ${second.id}`,
    );
    expect(await draft(user)).toBeUndefined();
    const third = TrainingPlanDetail.parse((await generateDraft(user)).body);
    const { rows } = await admin.execute<{ id: string }>(
      sql`select id from app.training_plans where user_id = ${user.userId}`,
    );
    expect(rows).toEqual([{ id: third.id }]);

    expect((await http(app).delete(`/v1/plans/${third.id}`).set('authorization', bearer(user))).status).toBe(204);
    expect(await draft(user)).toBeUndefined();
    expect((await plans(user)).items).toEqual([]);
  });

  it('keeps drafts to their owner', async () => {
    const owner = await newUser('health_data', 'ai_coach');
    const other = await newUser();
    const plan = TrainingPlanDetail.parse((await generateDraft(owner)).body);
    expect(await draft(other)).toBeUndefined();
    expect((await http(app).post(`/v1/plans/${plan.id}/accept`).set('authorization', bearer(other))).status).toBe(404);
    expect((await http(app).delete(`/v1/plans/${plan.id}`).set('authorization', bearer(other))).status).toBe(404);
    expect((await draft(owner))?.status).toBe('draft');
  });

  it('saves nothing when the plans break the rules twice, and charges every call', async () => {
    const user = await newUser('health_data', 'ai_coach');
    mode = 'jump';
    try {
      const before = calls;
      expect((await generateDraft(user)).body).toMatchObject({ code: 'ai_output_invalid' });
      expect(calls - before).toBe(2);
      expect((await plans(user)).items).toEqual([]);
      // Two of three calls used: the next run gets the last one, and its retry doesn't fit.
      expect((await generateDraft(user)).body).toMatchObject({ code: 'ai_quota_exceeded' });
      expect(calls - before).toBe(3);
      expect((await generateDraft(user)).body).toMatchObject({ code: 'ai_quota_exceeded' });
      expect(calls - before).toBe(3);
      expect((await plans(user)).items).toEqual([]);
    } finally {
      mode = 'valid';
    }
  });

  it('needs valid choices, both consents and a provider', async () => {
    const none = await newUser();
    const health = await newUser('health_data');
    const both = await newUser('health_data', 'ai_coach');
    // Choices are checked before the provider: on the unconfigured instance, to stay within the per-IP throttle.
    expect((await generate(both, { ...CHOICES, focus: 'strength' }, unconfigured)).body).toMatchObject({
      code: 'bad_request',
    });
    expect((await generate(both, { ...CHOICES, sports: [] }, unconfigured)).body).toMatchObject({
      code: 'bad_request',
    });
    expect((await generate(both, { ...CHOICES, weeks: 17 }, unconfigured)).body).toMatchObject({ code: 'bad_request' });
    expect((await generate(both, { ...CHOICES, daysPerWeek: 7 }, unconfigured)).body).toMatchObject({
      code: 'bad_request',
    });
    const lastWeek = { ...CHOICES, startDate: '9999-12-25', weeks: 1 };
    expect((await generate(both, { ...lastWeek, startDate: '9999-12-26' }, unconfigured)).body).toMatchObject({
      code: 'bad_request',
    });
    expect((await generate(both, { ...CHOICES, goal: 'Half\u0000marathon' }, unconfigured)).body).toMatchObject({
      code: 'bad_request',
    });
    // A plan ending on 9999-12-31 passes the checks (and only then needs the provider).
    expect((await generate(both, lastWeek, unconfigured)).body).toMatchObject({ code: 'ai_unavailable' });
    expect((await generate(none)).body).toMatchObject({ code: 'consent_required' });
    expect((await generate(health)).body).toMatchObject({ code: 'ai_consent_required' });
    expect((await generate(both, CHOICES, unconfigured)).body).toMatchObject({ code: 'ai_unavailable' });
    expect((await plans(both)).items).toEqual([]);
  });
});
