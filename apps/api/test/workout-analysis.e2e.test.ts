// The AI strength workout analysis (#520) against the LOCAL Supabase stack, with a stand-in model: queued when a
// finished workout is pushed (only with both consents), written by the worker's step (`analyseWorkout`) in the user's
// language with the workout's details and context (nutrition and medication only with `ai_nutrition`), dropped when a
// consent is withdrawn before the call, scoped to its owner, removed with its workout, and `unavailable` without a
// provider. Export and account deletion are covered by the data export and deletion suites (seedStrength).
import { randomUUID } from 'node:crypto';

import { type ConsentPurpose, consentVersions, WorkoutAnalysis } from '@enduva/contracts';
import { createDatabase, type Database, withWorkerTx } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { MockLanguageModelV4 } from 'ai/test';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { strengthOverview } from '../src/ai/context/strength-overview.js';
import { withAiEgress } from '../src/ai/egress.js';
import { analyseWorkout } from '../src/ai/training/workout-analysis.js';
import { syncEntities } from '../src/sync/entity.js';
import { fixtureModels } from './ai-fixtures.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: workout analysis e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const WORKER_URL = 'postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:54322/postgres';
const QUOTA = 5;

/** A stand-in model that answers every request and keeps the prompts it got. */
function standIn() {
  const prompts: string[] = [];
  const model = new MockLanguageModelV4({
    modelId: 'fixture-model',
    doGenerate: async (options) => {
      for (const message of options.prompt)
        if (message.role === 'user')
          for (const part of message.content) if (part.type === 'text') prompts.push(part.text);
      return {
        content: [{ type: 'text', text: JSON.stringify({ analysis: 'Add one squat set next week.' }) }],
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

const inputOf = (prompt: string) => JSON.parse(prompt.slice(prompt.indexOf('\n{') + 1)) as Record<string, unknown>;

describe.skipIf(auth === undefined)('AI workout analysis (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let unconfigured: NestExpressApplication;
  let admin: Database;
  let worker: Database;
  let squatId: string;
  const users: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    const env = testEnv({
      DATABASE_URL: LOCAL_POOLER_URL,
      AUTH_ISSUER: auth.issuer,
      PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
      AI_DAILY_QUOTA: String(QUOTA),
    });
    app = await createTestApp(env, {
      models: fixtureModels(standIn().model),
      syncEntities: syncEntities({ quota: QUOTA }),
    });
    unconfigured = await createTestApp(env);
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    worker = createDatabase({ connectionString: WORKER_URL, max: 2 });
    const { rows } = await admin.execute<{ id: string }>(
      sql`select e.id from app.exercises e join app.exercise_translations t on t.exercise_id = e.id and t.locale = 'de'
          where e.owner_user_id is null and 'quadriceps' = any(e.primary_muscles) order by e.id limit 1`,
    );
    squatId = rows[0]!.id;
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

  /**
   * Pushes a workout with one exercise of 3 sets of 5 at `kg` (default 100). It starts `hoursAgo` (default 1)
   * unless `started` is supplied, and is finished unless `finished` is false. Sets are completed by default.
   */
  async function push(
    user: Session,
    {
      finished = true,
      on = app,
      hoursAgo = 1,
      kg = 100,
      started,
      completedSets = true,
    }: {
      finished?: boolean;
      on?: typeof app;
      hoursAgo?: number;
      kg?: number;
      started?: number;
      completedSets?: boolean;
    } = {},
  ): Promise<string> {
    const [workoutId, exerciseRowId] = [randomUUID(), randomUUID()];
    started ??= Date.now() - hoursAgo * 3_600_000;
    const workout = {
      routineId: null,
      title: 'Secret leg day',
      startedAt: new Date(started).toISOString(),
      endedAt: finished ? new Date(started + 2_700_000).toISOString() : null,
      timeZone: 'Europe/Berlin',
      notes: 'Knee felt odd',
      source: 'web',
      recordingMode: 'none',
      healthkitSaveOwner: 'none',
      healthkitStatus: null,
      healthkitWorkoutUuid: null,
      avgHeartRate: null,
      maxHeartRate: null,
      energyKcal: null,
      rpe: 8,
    };
    lastWorkout = workout;
    const exercise = { workoutId, exerciseId: squatId, sortOrder: 0, supersetGroup: null, notes: 'Go deeper' };
    const set = (i: number) => ({
      workoutExerciseId: exerciseRowId,
      sortOrder: i,
      kind: 'normal',
      weightKg: kg,
      reps: 5,
      durationS: null,
      distanceM: null,
      rpe: null,
      rir: null,
      completedAt: completedSets ? new Date(started + (i + 1) * 180_000).toISOString() : null,
    });
    const mutation = (entity: string, entityId: string, payload: unknown) => ({
      mutationId: randomUUID(),
      entity,
      entityId,
      op: 'upsert',
      payload,
    });
    const mutations = [
      mutation('workout_exercise', exerciseRowId, exercise),
      ...[0, 1, 2].map((i) => mutation('workout_set', randomUUID(), set(i))),
      mutation('workout', workoutId, workout),
    ];
    // The parent first: a child of an unknown workout is rejected.
    mutations.unshift(mutations.pop()!);
    const res = await http(on).post('/v1/sync/push').set('authorization', bearer(user)).send({ mutations });
    expect(res.status).toBe(200);
    return workoutId;
  }
  /** The payload of the latest pushed workout. */
  let lastWorkout: Record<string, unknown> = {};
  const get = (user: Session, id: string, on = app) =>
    http(on).get(`/v1/workouts/${id}/analysis`).set('authorization', bearer(user));
  const regenerate = (user: Session, id: string, on = app) =>
    http(on).post(`/v1/workouts/${id}/analysis/regenerate`).set('authorization', bearer(user));
  const analysisOf = async (user: Session, id: string) => {
    const res = await get(user, id);
    expect(res.status).toBe(200);
    return WorkoutAnalysis.parse(res.body);
  };
  const work = async (user: Session, id: string) => {
    const { model, prompts } = standIn();
    const outcome = await analyseWorkout({ db: worker, models: fixtureModels(model) }, user.userId, id);
    return { outcome, prompts };
  };

  it('analyses a finished workout after its push, in the user’s language, and records the usage', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const id = await push(user);
    expect(await analysisOf(user, id)).toMatchObject({ status: 'pending' });

    const { outcome, prompts } = await work(user, id);
    expect(outcome).toBe('ready');
    expect(prompts).toHaveLength(1);
    const input = inputOf(prompts[0]!);
    expect(input['workout']).toMatchObject({
      workingSets: 3,
      volumeKg: 1500,
      rpe: 8,
      medianRestS: 180,
      exercises: [{ workingSets: 3, topWeightKg: 100, bestE1rmKg: 116.7, firstTime: true }],
    });
    // The library name in the user's language (de); none of the workout's free text.
    const { rows } = await admin.execute<{ name: string }>(
      sql`select name from app.exercise_translations where exercise_id = ${squatId} and locale = 'de'`,
    );
    expect((input['workout'] as { exercises: { name: string }[] }).exercises[0]!.name).toBe(rows[0]!.name);
    for (const text of ['Secret leg day', 'Knee felt odd', 'Go deeper']) expect(prompts[0]).not.toContain(text);

    expect(await analysisOf(user, id)).toMatchObject({
      status: 'ready',
      text: 'Add one squat set next week.',
      locale: 'de',
      prompt: 'workout-analysis@2',
      model: 'fixture-model',
    });
    const usage = await admin.execute(sql`select feature, prompt from app.ai_usage where user_id = ${user.userId}`);
    expect(usage.rows).toEqual([{ feature: 'workout_analysis', prompt: 'workout-analysis@2' }]);

    // Another accepted push of the finished workout (the RPE changed) keeps the analysis.
    const update = {
      mutationId: randomUUID(),
      entity: 'workout',
      entityId: id,
      op: 'upsert',
      baseVersion: 1,
      payload: { ...lastWorkout, rpe: 9 },
    };
    const res = await http(app)
      .post('/v1/sync/push')
      .set('authorization', bearer(user))
      .send({ mutations: [update] });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ results: [{ status: 'applied' }] });
    expect(await analysisOf(user, id)).toMatchObject({ status: 'ready', text: 'Add one squat set next week.' });

    // Regenerating queues it again, once.
    expect((await regenerate(user, id)).body).toMatchObject({ status: 'pending' });
    expect((await regenerate(user, id)).status).toBe(202);
    expect((await analysisOf(user, id)).text).toBeUndefined();
  });

  it('analyses a finished workout with no completed sets', async () => {
    const user = await newUser('health_data', 'ai_coach');
    await push(user, { hoursAgo: 48 });
    const id = await push(user, { completedSets: false });
    expect(await analysisOf(user, id)).toMatchObject({ status: 'pending' });

    const { outcome, prompts } = await work(user, id);
    expect(outcome).toBe('ready');
    expect(await analysisOf(user, id)).toMatchObject({ status: 'ready' });
    expect(prompts).toHaveLength(1);
    const input = inputOf(prompts[0]!);
    expect(input['workout']).toMatchObject({
      workingSets: 0,
      volumeKg: 0,
      exercises: [],
      muscles: {},
      medianRestS: null,
    });
    expect(input).not.toHaveProperty('progression');
  });

  it('compares with earlier workouts of the same exercise and the strength overview', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const started = Date.now() - 3_600_000;
    for (const [days, kg] of [
      [4, 105],
      [3, 95],
      [2, 95],
      [1, 95],
    ] as const)
      await push(user, { started: started - days * 86_400_000, kg });
    const id = await push(user, { started });
    const { outcome, prompts } = await work(user, id);
    expect(outcome).toBe('ready');
    const input = inputOf(prompts[0]!);
    expect(input['workout']).toMatchObject({
      exercises: [{ topWeightKg: 100 }],
    });
    expect(input['workout']).not.toMatchObject({ exercises: [{ newRecords: expect.anything() }] });
    expect(input['progression']).toEqual([
      {
        exercise: 0,
        previous: [1, 2, 3].map((daysAgo) => ({
          daysAgo,
          workingSets: 3,
          topWeightKg: 95,
          bestE1rmKg: 110.8,
          volumeKg: 1425,
        })),
      },
    ]);
    expect(input['strengthOverview']).toMatchObject({
      workoutsRecent: 4,
      muscles: [{ muscle: 'quadriceps', setsRecent: 12 }],
    });
  });

  it('marks omitted workout exercises and reserves trend slots for exercises with an estimate', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const id = await push(user);
    await admin.transaction(async (tx) => {
      await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: user.userId })}, true)`);
      await tx.execute(
        sql`with added as (
              insert into app.workout_exercises (id, user_id, workout_id, exercise_id, sort_order)
              select gen_random_uuid(), ${user.userId}, ${id}, e.id, row_number() over (order by e.id)
              from app.exercises e where e.owner_user_id is null and e.id <> ${squatId} order by e.id limit 15
              returning id
            )
            insert into app.workout_sets (id, user_id, workout_exercise_id, sort_order, kind, weight_kg, reps, completed_at)
            select gen_random_uuid(), ${user.userId}, added.id, n, 'normal', 50, 15, now() - make_interval(mins => n)
            from added cross join generate_series(1, 4) as n`,
      );
    });
    const { outcome, prompts } = await work(user, id);
    expect(outcome).toBe('ready');
    const workout = inputOf(prompts[0]!)['workout'] as { exercises: unknown[] };
    expect(workout.exercises).toHaveLength(15);
    expect(workout).toMatchObject({
      exercisesOmitted: 1,
      workingSets: 59,
    });
    const overview = await withWorkerTx(worker, user.userId, (tx) =>
      strengthOverview(tx, { before: new Date().toISOString() }),
    );
    expect(overview?.exercises).toEqual([expect.objectContaining({ e1rmKgRecent: 116.7 })]);
  });

  it('skips egress when the workout is deleted after the worker reads the pending request', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const id = await push(user);
    const { model } = standIn();
    const outcome = await analyseWorkout(
      {
        db: worker,
        models: fixtureModels(model),
        egress: async (userId, feature, run) => {
          expect((await http(app).delete(`/v1/workouts/${id}`).set('authorization', bearer(user))).status).toBe(204);
          return withAiEgress(worker, userId, feature, run);
        },
      },
      user.userId,
      id,
    );
    expect(outcome).toBe('dropped');
    expect(model.doGenerateCalls).toEqual([]);
    const usage = await admin.execute(sql`select feature from app.ai_usage where user_id = ${user.userId}`);
    expect(usage.rows).toEqual([]);
  });

  it.each([
    ['with', ['health_data', 'ai_coach', 'ai_nutrition']],
    ['without', ['health_data', 'ai_coach']],
  ] as const)('sends nutrition and medication only %s ai_nutrition', async (_, purposes) => {
    const user = await newUser(...purposes);
    const started = Date.now() - 3_600_000;
    const workoutDay = sql`(${new Date(started).toISOString()}::timestamptz at time zone 'Europe/Berlin')::date`;
    await admin.execute(
      sql`insert into app.medication_periods (user_id, substance, start_date, dose_amount, dose_unit, frequency, effect)
          values (${user.userId}, 'semaglutide', ${workoutDay} - 10, 0.5, 'mg', 'weekly', 'none')`,
    );
    await admin.transaction(async (tx) => {
      await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: user.userId })}, true)`);
      await tx.execute(
        sql`insert into app.diary_entries (id, user_id, date, meal, name, nutrients, source)
            values (gen_random_uuid(), ${user.userId}, ${workoutDay}, 'lunch',
                    'Grandma''s stew', '{"energyKcal": 700, "protein": 45, "carbohydrate": 60}', 'manual')`,
      );
    });
    const id = await push(user, { started });
    const { prompts } = await work(user, id);
    const input = inputOf(prompts[0]!);
    if (purposes.length === 3) {
      expect(input['nutrition']).toMatchObject({ days: [{ daysBefore: 0, kcal: 700, proteinG: 45 }] });
      expect(input['medication']).toMatchObject([{ substance: 'semaglutide', dose: 0.5 }]);
    } else {
      expect(input).not.toHaveProperty('nutrition');
      expect(input).not.toHaveProperty('medication');
    }
    expect(prompts[0]).not.toContain('stew');
  });

  it('queues and sends nothing without the AI consent, and says why', async () => {
    const user = await newUser('health_data');
    const id = await push(user);
    expect(await analysisOf(user, id)).toEqual({ status: 'unavailable', reason: 'ai_consent_required' });
    const res = await regenerate(user, id);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'ai_consent_required' });
  });

  it.each(['ai_coach', 'health_data'] as const)('drops a queued analysis when %s is withdrawn', async (purpose) => {
    const user = await newUser('health_data', 'ai_coach');
    const id = await push(user);
    await setConsent(user, purpose, false);
    const { outcome, prompts } = await work(user, id);
    expect(outcome).toBe('dropped');
    expect(prompts).toEqual([]);
    const rows = await admin.execute(sql`select from app.workout_analyses where workout_id = ${id}`);
    expect(rows.rows).toHaveLength(0);
  });

  it('needs the health-data consent to read it', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const id = await push(user);
    await setConsent(user, 'health_data', false);
    const res = await get(user, id);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'consent_required' });
  });

  it('is not queued or requested for a workout in progress', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const id = await push(user, { finished: false });
    expect((await get(user, id)).status).toBe(404);
    expect((await regenerate(user, id)).status).toBe(404);
    const rows = await admin.execute(sql`select from app.workout_analyses where workout_id = ${id}`);
    expect(rows.rows).toHaveLength(0);
  });

  it('is the owner’s only, and goes with its workout', async () => {
    const owner = await newUser('health_data', 'ai_coach');
    const other = await newUser('health_data', 'ai_coach');
    const id = await push(owner);
    expect((await get(other, id)).status).toBe(404);
    expect((await regenerate(other, id)).status).toBe(404);
    expect((await http(app).delete(`/v1/workouts/${id}`).set('authorization', bearer(owner))).status).toBe(204);
    expect((await get(owner, id)).status).toBe(404);
    const rows = await admin.execute(sql`select from app.workout_analyses where workout_id = ${id}`);
    expect(rows.rows).toHaveLength(0);
  });

  it('is unavailable without a provider: nothing is queued, regenerate is refused', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const id = await push(user, { on: unconfigured });
    expect((await get(user, id, unconfigured)).body).toEqual({ status: 'unavailable', reason: 'not_configured' });
    const res = await regenerate(user, id, unconfigured);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: 'ai_unavailable' });
  });
});
