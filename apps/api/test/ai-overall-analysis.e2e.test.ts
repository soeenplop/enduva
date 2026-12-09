// The overall AI analysis (#520) against the LOCAL Supabase stack: generated on request only with both consents,
// written by the worker's step (`analyseOverall`) with a stand-in model, kept as versions (list, get an old one),
// built from aggregates only (nutrition, active energy and medication only with `ai_nutrition`), dropped when a
// consent is withdrawn before the call, quota-limited, scoped to its owner, and unavailable without a provider. Export
// and account deletion are covered with every other table (data-export and account-deletion e2e, activity-fixtures).
import { randomUUID } from 'node:crypto';

import { type ConsentPurpose, consentVersions, OverallAnalysis, OverallAnalysisList } from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { analyseOverall } from '../src/ai/overall/analysis.js';
import { syncEntities } from '../src/sync/entity.js';
import { fixtureModels } from './ai-fixtures.js';
import { activityData } from './activity-fixtures.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: overall analysis e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const WORKER_URL = 'postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:54322/postgres';
const QUOTA = 3;

const OUTPUT = {
  assessment: 'Fitness is rising steadily.',
  risks: ['Monotony is high.'],
  focus: 'Keep the easy volume.',
  training: ['Add one rest day.', 'Keep long runs easy.'],
  nutrition: [],
};

/** A stand-in model that answers every request with `OUTPUT` and keeps the prompts it got. */
function standIn(beforeAnswer?: () => Promise<void>) {
  const prompts: string[] = [];
  const model = new MockLanguageModelV4({
    modelId: 'fixture-model',
    doGenerate: async (options) => {
      for (const message of options.prompt)
        if (message.role === 'user')
          for (const part of message.content) if (part.type === 'text') prompts.push(part.text);
      await beforeAnswer?.();
      return {
        content: [{ type: 'text', text: JSON.stringify(OUTPUT) }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 5, text: 5, reasoning: 0 },
        },
        response: { modelId: 'fixture-model' },
        warnings: [],
      };
    },
  });
  return { model, prompts };
}

describe.skipIf(auth === undefined)('overall AI analysis (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let unconfigured: NestExpressApplication;
  let admin: Database;
  let worker: Database;
  const users: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    const env = testEnv({
      DATABASE_URL: LOCAL_POOLER_URL,
      AUTH_ISSUER: auth.issuer,
      PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
      AI_DAILY_QUOTA: String(QUOTA),
    });
    // The API never calls the model; it only needs to know AI is configured.
    app = await createTestApp(env, {
      models: fixtureModels(standIn().model),
      syncEntities: syncEntities({ quota: 0 }),
    });
    unconfigured = await createTestApp(env);
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    worker = createDatabase({ connectionString: WORKER_URL, max: 2 });
  });

  afterAll(async () => {
    await Promise.all([app?.close(), unconfigured?.close()]);
    await Promise.allSettled(users.map((userId) => deleteUser(auth!, userId)));
    await Promise.all([admin?.$client.end(), worker?.$client.end()]);
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  const setConsent = async (user: Session, purpose: ConsentPurpose, granted: boolean) => {
    const body = granted
      ? { granted, consentVersion: consentVersions[purpose], source: 'web' }
      : { granted, source: 'web' };
    const res = await http(app).put(`/v1/me/consents/${purpose}`).set('authorization', bearer(user)).send(body);
    expect(res.status).toBe(200);
  };
  async function newUser(...purposes: ConsentPurpose[]): Promise<Session> {
    const session = await createUser(auth!);
    users.push(session.userId);
    for (const purpose of purposes) await setConsent(session, purpose, true);
    return session;
  }
  const generate = (user: Session, on = app) =>
    http(on).post('/v1/ai/overall-analyses').set('authorization', bearer(user));
  const list = (user: Session, on = app) => http(on).get('/v1/ai/overall-analyses').set('authorization', bearer(user));
  const get = (user: Session, id: string) =>
    http(app).get(`/v1/ai/overall-analyses/${id}`).set('authorization', bearer(user));
  const queued = async (user: Session) => {
    const res = await generate(user);
    expect(res.status).toBe(202);
    return OverallAnalysis.parse(res.body);
  };
  const work = async (user: Session, id: string) => {
    const { model, prompts } = standIn();
    const outcome = await analyseOverall({ db: worker, models: fixtureModels(model) }, user.userId, id);
    return { outcome, prompts };
  };
  const inputOf = (prompt: string) => JSON.parse(prompt.slice(prompt.indexOf('\n{') + 1)) as Record<string, unknown>;

  /** As the user: a run, a leg workout, a diary entry, a weight and a medication period, with free text everywhere. */
  async function seedData(user: Session) {
    const mutations = [
      {
        mutationId: randomUUID(),
        entity: 'activity',
        entityId: randomUUID(),
        op: 'upsert',
        payload: activityData({ startedAt: new Date(Date.now() - 86_400_000).toISOString() }),
      },
    ];
    expect((await http(app).post('/v1/sync/push').set('authorization', bearer(user)).send({ mutations })).status).toBe(
      200,
    );
    await admin.transaction(async (tx) => {
      await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: user.userId })}, true)`);
      const { rows } = await tx.execute<{ id: string }>(
        sql`insert into app.workouts (id, user_id, title, started_at, ended_at, time_zone, source, recording_mode,
                                      healthkit_save_owner, notes)
            values (gen_random_uuid(), ${user.userId}, 'Secret leg day', now() - interval '3 days',
                    now() - interval '3 days' + interval '1 hour', 'Europe/Berlin', 'web', 'none', 'none', 'Knee felt odd')
            returning id`,
      );
      const { rows: exercises } = await tx.execute<{ id: string }>(
        sql`insert into app.workout_exercises (id, user_id, workout_id, exercise_id, sort_order)
            select gen_random_uuid(), ${user.userId}, ${rows[0]!.id}, e.id, 0 from app.exercises e
            where e.owner_user_id is null and 'quadriceps' = any(e.primary_muscles) order by e.id limit 1
            returning id`,
      );
      for (const [i, kind] of ['warmup', 'normal', 'normal'].entries())
        await tx.execute(
          sql`insert into app.workout_sets (id, user_id, workout_exercise_id, sort_order, kind, weight_kg, reps,
                                            completed_at)
              values (gen_random_uuid(), ${user.userId}, ${exercises[0]!.id}, ${i}, ${kind}, 100, 5, now())`,
        );
      await tx.execute(
        sql`insert into app.diary_entries (id, user_id, date, meal, name, nutrients, source)
            values (gen_random_uuid(), ${user.userId}, (now() at time zone 'Europe/Berlin')::date, 'breakfast',
                    'Grandma''s porridge', '{"energyKcal": 450, "protein": 20, "carbohydrate": 60}', 'manual')`,
      );
      await tx.execute(
        sql`insert into app.body_metrics (id, user_id, kind, value, measured_at, time_zone, source)
            values (gen_random_uuid(), ${user.userId}, 'weight', 80.5, now() - interval '1 day', 'Europe/Berlin', 'manual')`,
      );
      await tx.execute(
        sql`insert into app.medication_periods (user_id, substance, custom_substance, start_date, dose_amount, dose_unit,
                                                frequency, effect, effect_value)
            values (${user.userId}, 'other', 'Secret Pill', current_date - 30, 2.5, 'mg', 'weekly', 'fixed', -200)`,
      );
      await tx.execute(
        sql`insert into app.daily_active_energy (user_id, day, kcal) values (${user.userId}, current_date - 1, 640)`,
      );
    });
  }

  it('generates versions on request, lists them and keeps the old ones readable', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const first = await queued(user);
    expect(first).toMatchObject({ status: 'pending' });
    // Idempotent while one is pending.
    expect((await queued(user)).id).toBe(first.id);

    expect((await work(user, first.id)).outcome).toBe('ready');
    const ready = OverallAnalysis.parse((await get(user, first.id)).body);
    expect(ready).toMatchObject({
      status: 'ready',
      output: OUTPUT,
      locale: 'de',
      prompt: 'overall-analysis@2',
      model: 'fixture-model',
      window: { blocks: [], dropped: [] },
    });
    expect(ready.window!.to).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const usage = await admin.execute(sql`select feature, prompt from app.ai_usage where user_id = ${user.userId}`);
    expect(usage.rows).toEqual([{ feature: 'overall_analysis', prompt: 'overall-analysis@2' }]);

    const second = await queued(user);
    expect(second.id).not.toBe(first.id);
    expect((await work(user, second.id)).outcome).toBe('ready');
    const listed = OverallAnalysisList.parse((await list(user)).body);
    expect(listed.availability).toBe('available');
    expect(listed.versions.map((v) => v.id)).toEqual([second.id, first.id]);
    expect(listed.versions.every((v) => v.output === undefined && v.status === 'ready')).toBe(true);
    // The old version stays as it was.
    expect((await get(user, first.id)).body).toEqual(ready);
  });

  it('only lets one worker send a pending version to the provider', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const { id } = await queued(user);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const { model } = standIn(async () => {
      entered.resolve();
      await release.promise;
    });
    const first = analyseOverall({ db: worker, models: fixtureModels(model) }, user.userId, id);
    try {
      await Promise.race([entered.promise, first]);
      const { outcome, prompts } = await work(user, id);
      expect(outcome).toBe('gone');
      expect(prompts).toEqual([]);
    } finally {
      release.resolve();
      expect(await first).toBe('ready');
    }
    expect(model.doGenerateCalls).toHaveLength(1);
    const usage = await admin.execute(sql`select feature from app.ai_usage where user_id = ${user.userId}`);
    expect(usage.rows).toEqual([{ feature: 'overall_analysis' }]);
  });

  it.each([
    ['with', ['health_data', 'ai_coach', 'ai_nutrition']],
    ['without', ['health_data', 'ai_coach']],
  ] as const)('sends aggregates only, nutrition and medication %s ai_nutrition', async (_, purposes) => {
    const user = await newUser(...purposes);
    await seedData(user);
    const { id } = await queued(user);
    const { outcome, prompts } = await work(user, id);
    expect(outcome).toBe('ready');
    expect(prompts).toHaveLength(1);
    const input = inputOf(prompts[0]!);
    expect(input).toHaveProperty('sports');
    expect(input['strength']).toMatchObject({ workoutsRecent: 1, muscles: [{ muscle: 'quadriceps', setsRecent: 2 }] });
    expect(input['body']).toMatchObject({ latestWeight: { kg: 80.5, daysAgo: 1 } });
    if (purposes.length === 3) {
      expect(input['nutrition']).toMatchObject({ days: [{ daysBefore: 0, kcal: 450 }] });
      expect(input['activeEnergy']).toEqual([
        { days: 7, daysMeasured: 1, avgKcal: 640 },
        { days: 28, daysMeasured: 1, avgKcal: 640 },
      ]);
      expect(input['medication']).toEqual([
        expect.objectContaining({ substance: 'other', dose: 2.5, kcalEffect: 'fixed', kcalEffectValue: -200 }),
      ]);
    } else for (const block of ['nutrition', 'activeEnergy', 'medication']) expect(input).not.toHaveProperty(block);
    const window = OverallAnalysis.parse((await get(user, id)).body).window!;
    expect(window.blocks).toEqual(Object.keys(input));
    for (const text of ['Secret leg day', 'Knee felt odd', 'porridge', 'Secret Pill', 'Morning run', 'Felt good'])
      expect(prompts[0]).not.toContain(text);
  });

  it('generates nothing without the AI consent, and says why', async () => {
    const user = await newUser('health_data');
    const res = await generate(user);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'ai_consent_required' });
    expect((await list(user)).body).toEqual({ availability: 'ai_consent_required', versions: [] });
  });

  it.each(['ai_coach', 'health_data'] as const)('drops a queued version when %s is withdrawn', async (purpose) => {
    const user = await newUser('health_data', 'ai_coach');
    await seedData(user);
    const { id } = await queued(user);
    await setConsent(user, purpose, false);
    const { outcome, prompts } = await work(user, id);
    expect(outcome).toBe('dropped');
    expect(prompts).toEqual([]);
    const rows = await admin.execute(sql`select from app.overall_analyses where id = ${id}`);
    expect(rows.rows).toHaveLength(0);
  });

  it('needs the health-data consent to read the versions', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const { id } = await queued(user);
    await setConsent(user, 'health_data', false);
    for (const res of [await list(user), await get(user, id)]) {
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: 'consent_required' });
    }
  });

  it('is limited by the daily quota, and replaces failed versions', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const { id } = await queued(user);
    const { model } = standIn(() => Promise.reject(new Error('Fixture provider failure')));
    await expect(analyseOverall({ db: worker, models: fixtureModels(model) }, user.userId, id)).rejects.toThrow(
      'Fixture provider failure',
    );
    expect(OverallAnalysis.parse((await get(user, id)).body).status).toBe('failed');
    const usage = await admin.execute(sql`select feature from app.ai_usage where user_id = ${user.userId}`);
    expect(usage.rows).toEqual([{ feature: 'overall_analysis' }]);
    await admin.execute(
      sql`insert into app.ai_usage (user_id, feature, prompt, model_id, input_tokens, output_tokens)
          select ${user.userId}, 'overall_analysis', 'overall-analysis@1', 'fixture-model', 1, 1
          from generate_series(1, ${QUOTA - 1})`,
    );
    const res = await generate(user);
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ code: 'ai_quota_exceeded' });
    await admin.execute(sql`delete from app.ai_usage where user_id = ${user.userId}`);
    const next = await queued(user);
    expect(OverallAnalysisList.parse((await list(user)).body).versions.map((v) => v.id)).toEqual([next.id]);
  });

  it('is the owner’s only', async () => {
    const owner = await newUser('health_data', 'ai_coach');
    const other = await newUser('health_data', 'ai_coach');
    const { id } = await queued(owner);
    expect((await get(other, id)).status).toBe(404);
    expect(OverallAnalysisList.parse((await list(other)).body).versions).toEqual([]);
    expect((await work(other, id)).outcome).toBe('gone');
  });

  it('is unavailable without a provider', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const res = await generate(user, unconfigured);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: 'ai_unavailable' });
    expect((await list(user, unconfigured)).body).toEqual({ availability: 'not_configured', versions: [] });
  });
});
