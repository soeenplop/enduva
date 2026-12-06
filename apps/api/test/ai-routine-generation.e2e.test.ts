// AI routine generation (task 2.11) against the LOCAL Supabase stack: it needs a provider, both consents and quota,
// offers only library exercises and returns drafts within the limits; each call counts towards the quota.
import { type ConsentPurpose, consentVersions, GeneratedProgram } from '@enduva/contracts';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { fixtureModels } from './ai-fixtures.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: routine generation e2e tests need `db:start` + `db:reset`');

const QUOTA = 2;
const BENCH_PRESS = '227b0340-fc52-4817-8537-977b4a401c56';
const CHOICES = { goal: 'strength', daysPerWeek: 1, experience: 'beginner', equipment: ['barbell'] };
const ANSWER = {
  name: 'Strength Basics',
  sessions: [
    {
      name: 'Full Body',
      exercises: [
        { exercise: 'barbell-squat', sets: 5, reps: 5, repsMax: null, restS: 180 },
        { exercise: 'barbell-bench-press-medium-grip', sets: 3, reps: 5, repsMax: 8, restS: 180 },
        { exercise: 'leg-press-machine', sets: 3, reps: 10, repsMax: 12, restS: 90 },
        { exercise: 'pullups', sets: 3, reps: 5, repsMax: 8, restS: 120 },
      ],
    },
  ],
};

/** How the fixture model answers: valid, valid after a delay, or with no JSON (invalid structured output). */
let mode: 'valid' | 'slow' | 'invalid' = 'valid';

describe.skipIf(auth === undefined)('AI routine generation (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  /** A second API instance on the same database. */
  let other: NestExpressApplication;
  let unconfigured: NestExpressApplication;
  const prompts: string[] = [];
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
      doGenerate: async (options) => {
        prompts.push(JSON.stringify(options.prompt));
        if (mode === 'slow') await new Promise((resolve) => setTimeout(resolve, 500));
        return {
          content: [{ type: 'text', text: mode === 'invalid' ? 'no program' : JSON.stringify(ANSWER) }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: { total: 900, noCache: 900, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 120, text: 120, reasoning: 0 },
          },
          response: { modelId: 'fixture-model' },
          warnings: [],
        };
      },
    });
    app = await createTestApp(env, { models: fixtureModels(model) });
    other = await createTestApp(env, { models: fixtureModels(model) });
    unconfigured = await createTestApp(env);
  });

  afterAll(async () => {
    await Promise.all([app?.close(), other?.close(), unconfigured?.close()]);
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
    http(on).post('/v1/ai/routine-generations').set('authorization', bearer(user)).send(body);

  it('returns library-only drafts within the limits, until the quota is used up', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const res = await generate(user);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const program = GeneratedProgram.parse(res.body);
    expect(program).toMatchObject({ name: 'Strength Basics', prompt: 'routine-generation@1', model: 'fixture-model' });
    const [routine] = program.routines;
    // The unknown key is dropped; squat sets are capped at the beginner's 4 per exercise.
    expect(routine!.exercises.map((e) => e.sets.length)).toEqual([4, 3, 3]);
    expect(routine!.exercises[1]!.exerciseId).toBe(BENCH_PRESS);
    // Only library keys for barbell and bodyweight exercises were offered.
    expect(prompts.at(-1)).toContain('barbell-squat');
    expect(prompts.at(-1)).toContain('pushups');
    expect(prompts.at(-1)).not.toContain('dumbbell-bench-press');
    expect((await generate(user)).status).toBe(200);
    expect((await generate(user)).body).toMatchObject({ code: 'ai_quota_exceeded' });
  });

  it('charges a run whose output is invalid twice', async () => {
    const user = await newUser('health_data', 'ai_coach');
    mode = 'invalid';
    try {
      const before = prompts.length;
      // On the second instance, to stay within the per-IP throttle of the first.
      expect((await generate(user, CHOICES, other)).body).toMatchObject({ code: 'ai_output_invalid' });
      expect((await generate(user, CHOICES, other)).body).toMatchObject({ code: 'ai_output_invalid' });
      expect((await generate(user, CHOICES, other)).body).toMatchObject({ code: 'ai_quota_exceeded' });
      expect(prompts.length - before).toBe(4);
    } finally {
      mode = 'valid';
    }
  });

  it('lets concurrent runs take the last quota slot only once', async () => {
    const user = await newUser('health_data', 'ai_coach');
    expect((await generate(user)).status).toBe(200);
    mode = 'slow';
    try {
      const before = prompts.length;
      // Two instances, so the per-instance single flight doesn't decide: the quota lock does.
      const results = await Promise.all([generate(user), generate(user, CHOICES, other)]);
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 429]);
      expect(results.find((r) => r.status === 429)!.body).toMatchObject({ code: 'ai_quota_exceeded' });
      expect(prompts.length - before).toBe(1);
    } finally {
      mode = 'valid';
    }
  });

  it('runs one generation per user and instance at a time', async () => {
    const user = await newUser('health_data', 'ai_coach');
    mode = 'slow';
    try {
      const results = await Promise.all([generate(user, CHOICES, other), generate(user, CHOICES, other)]);
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 429]);
      expect(results.find((r) => r.status === 429)!.body).toMatchObject({ code: 'rate_limited' });
    } finally {
      mode = 'valid';
    }
  });

  it('needs valid choices, both consents and a provider', async () => {
    const none = await newUser();
    const health = await newUser('health_data');
    const both = await newUser('health_data', 'ai_coach');
    expect((await generate(both, { ...CHOICES, daysPerWeek: 7 })).body).toMatchObject({ code: 'bad_request' });
    expect((await generate(none)).body).toMatchObject({ code: 'consent_required' });
    expect((await generate(health)).body).toMatchObject({ code: 'ai_consent_required' });
    expect((await generate(both, CHOICES, unconfigured)).body).toMatchObject({ code: 'ai_unavailable' });
  });
});
