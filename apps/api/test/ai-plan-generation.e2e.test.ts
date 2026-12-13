// AI plan generation (task 4.2) against the LOCAL Supabase stack: it needs a provider, both consents and quota, saves a
// valid plan as an `ai` plan with its sessions, and saves nothing when the model's plans break the rules twice; each
// call counts towards the quota.
import { type ConsentPurpose, consentVersions, TrainingPlanDetail } from '@enduva/contracts';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { fixtureModels } from './ai-fixtures.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { answer, CHOICES } from './plan-generation-fixtures.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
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
  let calls = 0;
  const users: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    const env = testEnv({
      DATABASE_URL: LOCAL_POOLER_URL,
      AUTH_ISSUER: auth.issuer,
      PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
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
  });

  afterAll(async () => {
    await Promise.all([app?.close(), unconfigured?.close()]);
    await Promise.allSettled(users.map((userId) => deleteUser(auth!, userId)));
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

  it('saves a valid plan as an AI plan with its sessions', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const res = await generate(user);
    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    const plan = TrainingPlanDetail.parse(res.body);
    expect(plan).toMatchObject({
      name: 'Half Marathon Base',
      goal: 'First half marathon in April',
      focus: 'hybrid',
      status: 'active',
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
    const stored = await http(app).get(`/v1/plans/${plan.id}`).set('authorization', bearer(user));
    expect(stored.body).toEqual(res.body);
  });

  it('saves nothing when the plans break the rules twice, and charges every call', async () => {
    const user = await newUser('health_data', 'ai_coach');
    mode = 'jump';
    try {
      const before = calls;
      expect((await generate(user)).body).toMatchObject({ code: 'ai_output_invalid' });
      expect(calls - before).toBe(2);
      expect((await plans(user)).items).toEqual([]);
      // Two of three calls used: the next run gets the last one, and its retry doesn't fit.
      expect((await generate(user)).body).toMatchObject({ code: 'ai_quota_exceeded' });
      expect(calls - before).toBe(3);
      expect((await generate(user)).body).toMatchObject({ code: 'ai_quota_exceeded' });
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
