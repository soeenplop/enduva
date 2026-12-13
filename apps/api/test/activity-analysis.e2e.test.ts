// The AI activity analysis (task 1.9) against the LOCAL Supabase stack: queued on ingest or on request only with both
// consents, written by the worker's step (`analyse`) from a recorded fixture in the user's language, dropped when a
// consent is withdrawn before the call, built with the user's context (strength and body weight; nutrition, medication
// and the weight goal only with `ai_nutrition`, #518, #520), quota-limited (under the user's quota lock), scoped to its owner, and
// `unavailable` without a provider.
import { randomUUID } from 'node:crypto';

import { ActivityAnalysis, type ConsentPurpose, consentVersions, SyncPushResponse } from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { activityAnalysisPrompt } from '../src/ai/prompts/activity-analysis.js';
import { AiOutputInvalid } from '../src/ai/run.js';
import { analyse } from '../src/ai/training/analysis.js';
import * as usage from '../src/ai/usage.js';
import type { Storage } from '../src/storage/storage.js';
import { syncEntities } from '../src/sync/entity.js';
import { fixtureModels, loadRecording, replay } from './ai-fixtures.js';
import { activityData } from './activity-fixtures.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: activity analysis e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const WORKER_URL = 'postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:54322/postgres';
const QUOTA = 3;

/** A run that started an hour ago (analysed on ingest), or on a day long past (only on request). */
const recent = () => activityData({ startedAt: new Date(Date.now() - 3_600_000).toISOString() });
const old = () => activityData({ startedAt: '2026-01-10T07:30:00.000Z' });

describe.skipIf(auth === undefined)('AI activity analysis (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let unconfigured: NestExpressApplication;
  let admin: Database;
  let worker: Database;
  const users: string[] = [];
  const recording = () => loadRecording('activity-analysis-e2e', activityAnalysisPrompt);

  beforeAll(async () => {
    if (auth === undefined) return;
    const env = testEnv({
      DATABASE_URL: LOCAL_POOLER_URL,
      AUTH_ISSUER: auth.issuer,
      PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
      AI_DAILY_QUOTA: String(QUOTA),
    });
    // The API never calls the model; it only needs to know AI is configured.
    const models = fixtureModels(replay(recording()));
    app = await createTestApp(env, { models, syncEntities: syncEntities({ quota: QUOTA }) });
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
  async function push(user: Session, data = recent(), on = app): Promise<string> {
    const mutations = [
      { mutationId: randomUUID(), entity: 'activity', entityId: randomUUID(), op: 'upsert', payload: data },
    ];
    const res = await http(on).post('/v1/sync/push').set('authorization', bearer(user)).send({ mutations });
    expect(res.status).toBe(200);
    return SyncPushResponse.parse(res.body).results[0]!.record!.id;
  }
  const get = (user: Session, id: string, on = app) =>
    http(on).get(`/v1/activities/${id}/analysis`).set('authorization', bearer(user));
  const regenerate = (user: Session, id: string, on = app) =>
    http(on).post(`/v1/activities/${id}/analysis/regenerate`).set('authorization', bearer(user));
  const analysisOf = async (user: Session, id: string) => {
    const res = await get(user, id);
    expect(res.status).toBe(200);
    return ActivityAnalysis.parse(res.body);
  };
  const work = (user: Session, id: string, model = replay(recording()), storage?: Storage) =>
    analyse({ db: worker, models: fixtureModels(model), storage }, user.userId, id).then((outcome) => ({
      outcome,
      model,
    }));
  /** A stream row for the activity, so the analysis looks for its object. */
  const addStreamRow = (user: Session, id: string) =>
    admin.execute(
      sql`insert into app.activity_streams (activity_id, user_id, sample_count, duration_s, channels, preview)
          values (${id}, ${user.userId}, 1, 0, '{heartRate}', '{}')`,
    );
  /** Storage that has no objects and records which ones were asked for. */
  const spyStorage = () => {
    const opened: string[] = [];
    const storage = {
      open: async (_bucket: string, path: string) => (opened.push(path), undefined),
    } as unknown as Storage;
    return { storage, opened };
  };

  it('analyses a new activity after ingest, in the user’s language, and records the usage', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const id = await push(user);
    expect(await analysisOf(user, id)).toMatchObject({ status: 'pending' });

    // With both consents the stream is looked for (zones and drift); this one has no object, so they're left out.
    await addStreamRow(user, id);
    const { storage, opened } = spyStorage();
    const { outcome, model } = await work(user, id, replay(recording()), storage);
    expect(outcome).toBe('ready');
    expect(opened).toHaveLength(2);
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(await analysisOf(user, id)).toMatchObject({
      status: 'ready',
      text: (JSON.parse(recording().responses[0]!.text) as { analysis: string }).analysis,
      locale: 'de',
      prompt: 'activity-analysis@4',
      model: 'fixture-model',
    });
    const usage = await admin.execute(sql`select feature, prompt from app.ai_usage where user_id = ${user.userId}`);
    expect(usage.rows).toEqual([{ feature: 'activity_analysis', prompt: 'activity-analysis@4' }]);

    // Regenerating queues it again, once, however often it is asked.
    expect((await regenerate(user, id)).body).toMatchObject({ status: 'pending' });
    expect((await regenerate(user, id)).status).toBe(202);
    expect((await analysisOf(user, id)).text).toBeUndefined();
  });

  /** A model that answers every request and keeps the prompts it got. */
  function capture() {
    const prompts: string[] = [];
    const model = new MockLanguageModelV4({
      modelId: 'fixture-model',
      doGenerate: async (options) => {
        for (const message of options.prompt)
          if (message.role === 'user')
            for (const part of message.content) if (part.type === 'text') prompts.push(part.text);
        return {
          content: [{ type: 'text', text: JSON.stringify({ analysis: 'Easy does it.' }) }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
          response: { modelId: 'fixture-model' },
          warnings: [],
        };
      },
    });
    return { model, prompts };
  }

  /** As the user: yesterday's leg workout (3 working sets, a warm-up) and a diary entry on the day of the run an
   *  hour ago (yesterday just after midnight), with free text. */
  async function seedContext(user: Session) {
    await admin.transaction(async (tx) => {
      await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: user.userId })}, true)`);
      const { rows } = await tx.execute<{ id: string }>(
        sql`insert into app.workouts (id, user_id, title, started_at, ended_at, time_zone, source, recording_mode,
                                      healthkit_save_owner, notes)
            values (gen_random_uuid(), ${user.userId}, 'Secret leg day', now() - interval '20 hours',
                    now() - interval '19 hours', 'Europe/Berlin', 'web', 'none', 'none', 'Knee felt odd')
            returning id`,
      );
      const { rows: exercises } = await tx.execute<{ id: string }>(
        sql`insert into app.workout_exercises (id, user_id, workout_id, exercise_id, sort_order)
            select gen_random_uuid(), ${user.userId}, ${rows[0]!.id}, e.id, 0 from app.exercises e
            where e.owner_user_id is null and 'quadriceps' = any(e.primary_muscles) order by e.id limit 1
            returning id`,
      );
      for (const [i, kind] of ['warmup', 'normal', 'normal', 'normal'].entries())
        await tx.execute(
          sql`insert into app.workout_sets (id, user_id, workout_exercise_id, sort_order, kind, weight_kg, reps,
                                            completed_at)
              values (gen_random_uuid(), ${user.userId}, ${exercises[0]!.id}, ${i}, ${kind}, 100, 5, now())`,
        );
      await tx.execute(
        sql`insert into app.diary_entries (id, user_id, date, meal, name, nutrients, source)
            values (gen_random_uuid(), ${user.userId}, ((now() - interval '1 hour') at time zone 'Europe/Berlin')::date, 'breakfast',
                    'Grandma''s porridge', '{"energyKcal": 450, "protein": 20, "carbohydrate": 60}', 'manual')`,
      );
    });
  }

  it.each([
    ['with', ['health_data', 'ai_coach', 'ai_nutrition']],
    ['without', ['health_data', 'ai_coach']],
  ] as const)('sends recent strength, and nutrition aggregates only %s ai_nutrition', async (_, purposes) => {
    const user = await newUser(...purposes);
    await seedContext(user);
    const id = await push(user);
    const { model, prompts } = capture();
    expect((await work(user, id, model as never)).outcome).toBe('ready');
    expect(prompts).toHaveLength(1);
    const input = JSON.parse(prompts[0]!.slice(prompts[0]!.indexOf('\n{') + 1)) as Record<string, unknown>;
    expect(input['strength']).toEqual([
      {
        hoursBefore: 19,
        durationMin: 60,
        workingSets: 3,
        volumeKg: 1500,
        muscles: { quadriceps: 3 },
        rpe: null,
        load: null,
      },
    ]);
    if (purposes.length === 3) {
      expect(input['nutrition']).toMatchObject({ days: [{ daysBefore: 0, kcal: 450, proteinG: 20, carbsG: 60 }] });
    } else expect(input).not.toHaveProperty('nutrition');
    for (const text of ['Secret leg day', 'Knee felt odd', 'porridge', 'Morning run', 'Felt good', 'Apple Watch'])
      expect(prompts[0]).not.toContain(text);
  });

  it.each([
    ['with', ['health_data', 'ai_coach', 'ai_nutrition']],
    ['without', ['health_data', 'ai_coach']],
  ] as const)(
    'sends body weight, and medication and the weight goal only %s ai_nutrition (#520)',
    async (_, purposes) => {
      const user = await newUser(...purposes);
      await admin.transaction(async (tx) => {
        await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: user.userId })}, true)`);
        await tx.execute(
          sql`insert into app.body_metrics (id, user_id, kind, value, measured_at, time_zone, source)
            values (gen_random_uuid(), ${user.userId}, 'weight', 80.4, now() - interval '2 days', 'Europe/Berlin',
                    'manual')`,
        );
      });
      await admin.execute(
        sql`insert into app.nutrition_goals (user_id, goal, pace_kg_per_week, activity_level)
          values (${user.userId}, 'lose', 0.5, 'moderate')`,
      );
      await admin.execute(
        sql`insert into app.medication_periods (user_id, substance, custom_substance, start_date, dose_amount, dose_unit,
                                              frequency, effect, effect_value)
          values (${user.userId}, 'other', 'Secret pill', current_date - 30, 1.5, 'mg', 'daily', 'percent', -10)`,
      );
      const id = await push(user);
      const { model, prompts } = capture();
      expect((await work(user, id, model as never)).outcome).toBe('ready');
      const input = JSON.parse(prompts[0]!.slice(prompts[0]!.indexOf('\n{') + 1)) as Record<string, unknown>;
      expect(input['body']).toMatchObject({ latestWeight: { kg: 80.4, daysAgo: 1 }, weightWeeks: [{ kg: 80.4 }] });
      if (purposes.length === 3) {
        expect(input['body']).toMatchObject({ goal: { type: 'lose', paceKgPerWeek: 0.5 } });
        expect(input['medication']).toEqual([
          {
            substance: 'other',
            dose: 1.5,
            doseUnit: 'mg',
            frequency: 'daily',
            startedDaysAgo: expect.any(Number),
            endedDaysAgo: null,
            kcalEffect: 'percent',
            kcalEffectValue: -10,
          },
        ]);
      } else {
        expect(input['body']).not.toHaveProperty('goal');
        expect(input).not.toHaveProperty('medication');
      }
      expect(prompts[0]).not.toContain('Secret pill');
    },
  );

  it('queues an older activity only on request', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const id = await push(user, old());
    expect(await analysisOf(user, id)).toEqual({ status: 'none' });
    const res = await regenerate(user, id);
    expect(res.status).toBe(202);
    expect(ActivityAnalysis.parse(res.body)).toMatchObject({ status: 'pending' });
  });

  it('queues and sends nothing without the AI consent, and says why', async () => {
    const user = await newUser('health_data');
    const id = await push(user);
    expect(await analysisOf(user, id)).toEqual({ status: 'unavailable', reason: 'ai_consent_required' });
    const res = await regenerate(user, id);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'ai_consent_required' });
    expect((await get(user, id)).body).toEqual({ status: 'unavailable', reason: 'ai_consent_required' });
  });

  it.each(['ai_coach', 'health_data'] as const)(
    'drops a queued analysis when %s is withdrawn, before reading its stream',
    async (purpose) => {
      const user = await newUser('health_data', 'ai_coach');
      const id = await push(user);
      await addStreamRow(user, id);
      await setConsent(user, purpose, false);
      const { storage, opened } = spyStorage();
      const { outcome, model } = await work(user, id, replay(recording()), storage);
      expect(outcome).toBe('dropped');
      expect(model.doGenerateCalls).toHaveLength(0);
      // Nothing of the activity was processed: its stream was never opened.
      expect(opened).toEqual([]);
      const rows = await admin.execute(sql`select from app.activity_analyses where activity_id = ${id}`);
      expect(rows.rows).toHaveLength(0);
    },
  );

  it('needs the health-data consent to read it', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const id = await push(user);
    await setConsent(user, 'health_data', false);
    const res = await get(user, id);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'consent_required' });
  });

  it('is limited by the daily quota', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const id = await push(user, old());
    await admin.execute(
      sql`insert into app.ai_usage (user_id, feature, prompt, model_id, input_tokens, output_tokens)
          select ${user.userId}, 'activity_analysis', 'activity-analysis@1', 'fixture-model', 1, 1
          from generate_series(1, ${QUOTA})`,
    );
    const res = await regenerate(user, id);
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ code: 'ai_quota_exceeded' });
    // An ingest past the quota queues nothing either.
    expect(await analysisOf(user, await push(user))).toEqual({ status: 'none' });
  });

  it('retries invalid output in the worker only while the quota has room for the second call', async () => {
    /** A model that never answers with an analysis, counting its calls. */
    const invalid = () =>
      new MockLanguageModelV4({
        modelId: 'fixture-model',
        doGenerate: async () => ({
          content: [{ type: 'text', text: 'no analysis' }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
          warnings: [],
        }),
      });
    const usedBefore = async (user: Session, calls: number) =>
      admin.execute(
        sql`insert into app.ai_usage (user_id, feature, prompt, model_id, input_tokens, output_tokens)
            select ${user.userId}, 'activity_analysis', 'activity-analysis@1', 'fixture-model', 1, 1
            from generate_series(1, ${calls})`,
      );
    const run = async (used: number) => {
      const user = await newUser('health_data', 'ai_coach');
      await usedBefore(user, used);
      const id = await push(user);
      expect(await analysisOf(user, id)).toMatchObject({ status: 'pending' });
      const model = invalid();
      const deps = { db: worker, models: fixtureModels(model), beforeRetry: usage.workerRetryWithinQuota(QUOTA) };
      await expect(analyse(deps, user.userId, id)).rejects.toBeInstanceOf(AiOutputInvalid);
      expect(await analysisOf(user, id)).toMatchObject({ status: 'failed' });
      const { rows } = await admin.execute<{ n: number }>(
        sql`select count(*)::int as n from app.ai_usage where user_id = ${user.userId}`,
      );
      return { sends: model.doGenerateCalls.length, calls: rows[0]!.n };
    };
    // The job holds the last of three calls: its invalid answer isn't retried.
    expect(await run(QUOTA - 1)).toEqual({ sends: 1, calls: QUOTA });
    // With room for both calls it is.
    expect(await run(QUOTA - 2)).toEqual({ sends: 2, calls: QUOTA });
  });

  it('checks quota only after acquiring the user’s quota lock', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const id = await push(user, old());
    const withinQuota = vi.spyOn(usage, 'withinQuota');
    try {
      // A routine generation holds this lock through its model call.
      await admin.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`ai_quota:${user.userId}`}, 0))`);
        const res = await regenerate(user, id);
        expect(res.status).toBe(429);
        expect(res.body).toMatchObject({ code: 'rate_limited' });
        expect(withinQuota).not.toHaveBeenCalled();

        expect(await analysisOf(user, await push(user))).toEqual({ status: 'none' });
        expect(withinQuota).not.toHaveBeenCalled();
      });

      expect(await analysisOf(user, id)).toEqual({ status: 'none' });
      expect((await regenerate(user, id)).status).toBe(202);
      expect(withinQuota).toHaveBeenCalledTimes(1);

      expect(await analysisOf(user, await push(user))).toMatchObject({ status: 'pending' });
      expect(withinQuota).toHaveBeenCalledTimes(2);
    } finally {
      withinQuota.mockRestore();
    }
  });

  it('is the owner’s only', async () => {
    const owner = await newUser('health_data', 'ai_coach');
    const other = await newUser('health_data', 'ai_coach');
    const id = await push(owner);
    expect((await get(other, id)).status).toBe(404);
    expect((await regenerate(other, id)).status).toBe(404);
    expect((await analysisOf(owner, id)).status).toBe('pending');
  });

  it('goes with its activity', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const id = await push(user);
    expect((await http(app).delete(`/v1/activities/${id}`).set('authorization', bearer(user))).status).toBe(204);
    expect((await get(user, id)).status).toBe(404);
    const rows = await admin.execute(sql`select from app.activity_analyses where activity_id = ${id}`);
    expect(rows.rows).toHaveLength(0);
  });

  it('is unavailable without a provider: nothing is queued, regenerate is refused', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const id = await push(user, recent(), unconfigured);
    expect((await get(user, id, unconfigured)).body).toEqual({ status: 'unavailable', reason: 'not_configured' });
    const res = await regenerate(user, id, unconfigured);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: 'ai_unavailable' });
    const rows = await admin.execute(sql`select from app.activity_analyses where activity_id = ${id}`);
    expect(rows.rows).toHaveLength(0);
  });
});
