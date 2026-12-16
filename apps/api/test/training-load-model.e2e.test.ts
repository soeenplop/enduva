// The load model setting (#699, ADR-0006 → Load models) against the LOCAL Supabase stack: TRIMP^exp by default,
// switching to TSS and back through `PATCH /v1/me` recomputes the user's loads and series and leaves other users alone,
// and the one-off rebuild marker of the …_trimp_load_model migration recomputes every stored load, idempotently.
import { randomUUID } from 'node:crypto';

import { type ActivityData, consentVersions, SyncPushResponse, type WorkoutData } from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import { trimpPerMinute, TRIMP_COEFFICIENTS, TRIMP_COEFFICIENTS_UNKNOWN } from '@enduva/domain';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type Storage, supabaseStorage } from '../src/storage/storage.js';
import { rebuildUserLoads, recomputeConsentedUserLoad, recomputePendingLoads } from '../src/training-load/recompute.js';
import { activityData } from './activity-fixtures.js';
import {
  ADMIN_URL,
  API_URL,
  localAuth,
  newUser as createUser,
  removeTestUser,
  type Session,
  WORKER_URL,
} from './local-supabase.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: training load model e2e tests need `db:start` + `db:reset`');

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const at = (date: string, time: string) => `${date}T${time}:00.000Z`;

/** One hour at RPE 8 (IF 1.0) on TRIMP^exp with the default heart-rate reserve at threshold (0.85). */
const rpe8Hour = (coefficients = TRIMP_COEFFICIENTS_UNKNOWN) => 60 * trimpPerMinute(0.85, coefficients);

const workout = (date: string): WorkoutData => ({
  routineId: null,
  title: 'Push A',
  startedAt: at(date, '11:00'),
  endedAt: at(date, '12:00'),
  timeZone: 'Europe/Berlin',
  notes: null,
  source: 'watch',
  recordingMode: 'mirrored',
  healthkitSaveOwner: 'watch',
  healthkitStatus: 'saved',
  healthkitWorkoutUuid: null,
  avgHeartRate: null,
  maxHeartRate: null,
  energyKcal: null,
  rpe: 8,
});

describe.skipIf(auth === undefined)('training load model (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let admin: Database;
  let worker: Database;
  let storage: Storage;
  const created: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    const supabaseUrl = auth.issuer.replace(/\/auth\/v1$/, '');
    app = await createTestApp(
      testEnv({
        DATABASE_URL: API_URL,
        AUTH_ISSUER: auth.issuer,
        SUPABASE_URL: supabaseUrl,
        SUPABASE_SECRET_KEY: auth.secretKey,
      }),
    );
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    worker = createDatabase({ connectionString: WORKER_URL, max: 3 });
    storage = supabaseStorage(supabaseUrl, auth.secretKey);
  });

  afterAll(async () => {
    await app?.close();
    await Promise.allSettled(created.map((userId) => removeTestUser(auth!, userId)));
    await Promise.all([admin?.$client.end(), worker?.$client.end()]);
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  async function newUser(): Promise<Session> {
    const session = await createUser(auth!);
    created.push(session.userId);
    const consent = { granted: true, consentVersion: consentVersions.health_data, source: 'ios' };
    const res = await http(app).put('/v1/me/consents/health_data').set('authorization', bearer(session)).send(consent);
    expect(res.status).toBe(200);
    return session;
  }
  async function push(user: Session, entity: string, payload: ActivityData | WorkoutData): Promise<string> {
    const id = randomUUID();
    const mutations = [{ mutationId: randomUUID(), entity, entityId: id, op: 'upsert', payload }];
    const res = await http(app).post('/v1/sync/push').set('authorization', bearer(user)).send({ mutations });
    expect(SyncPushResponse.parse(res.body).results[0]!.status).toBe('applied');
    return id;
  }
  async function patchMe(user: Session, body: object) {
    const me = await http(app).get('/v1/me').set('authorization', bearer(user));
    return http(app)
      .patch('/v1/me')
      .set('authorization', bearer(user))
      .set('if-match', me.headers['etag'] as string)
      .send(body);
  }
  const activityLoad = async (id: string) =>
    (
      await admin.execute<{ load: number | null; method: string | null; version: string }>(
        sql`select load_value as load, method, thresholds_version as version from app.activity_load
            where activity_id = ${id}`,
      )
    ).rows[0];
  const workoutLoad = async (id: string) =>
    (
      await admin.execute<{ load: number | null; model: string | null }>(
        sql`select load_value as load, load_model as model from app.workout_load where workout_id = ${id}`,
      )
    ).rows[0];
  const pendingFrom = async (user: Session) =>
    (
      await admin.execute<{ from: string }>(
        sql`select from_date::text as from from app.training_load_recompute where user_id = ${user.userId}`,
      )
    ).rows[0]?.from;
  const seriesLoad = async (user: Session, date: string) =>
    (
      await admin.execute<{ load: number }>(
        sql`select load from app.daily_training_load where user_id = ${user.userId} and date = ${date}::date`,
      )
    ).rows[0]?.load;
  const recompute = (user: Session) => recomputeConsentedUserLoad(worker, storage, user.userId);

  it('scores new users on TRIMP^exp and serves the model with the series', async () => {
    const user = await newUser();
    const me = await http(app).get('/v1/me').set('authorization', bearer(user));
    expect(me.body.loadModel).toBe('trimp');

    const date = daysAgo(1);
    const activityId = await push(user, 'activity', activityData({ startedAt: at(date, '07:00'), rpe: 8 }));
    const workoutId = await push(user, 'workout', workout(date));
    // No thresholds: sRPE on the TRIMP scale through the default reserve, the mean coefficients without a sex.
    expect((await activityLoad(activityId))!.load).toBeCloseTo(rpe8Hour(), 6);
    expect(await workoutLoad(workoutId)).toEqual({ load: expect.closeTo(rpe8Hour(), 6), model: 'trimp' });
    await recompute(user);

    const series = await http(app).get(`/v1/training-load?from=${date}&to=${date}`).set('authorization', bearer(user));
    expect(series.body).toMatchObject({ pending: false, model: 'trimp', formBands: { fresh: 8.75, fatigued: -17.5 } });
    expect(series.body.days[0].load).toBeCloseTo(2 * rpe8Hour(), 6);

    const summary = await http(app).get(`/v1/summaries/weekly?week=${date}`).set('authorization', bearer(user));
    expect(summary.body.training.loadModel).toBe('trimp');
  });

  it('recomputes the user’s loads and series on a switch of the model or the sex, and only theirs', async () => {
    const user = await newUser();
    const other = await newUser();
    const date = daysAgo(2);
    const activityId = await push(user, 'activity', activityData({ startedAt: at(date, '07:00'), rpe: 8 }));
    const workoutId = await push(user, 'workout', workout(date));
    const othersId = await push(other, 'activity', activityData({ startedAt: at(date, '07:00'), rpe: 8 }));
    await recompute(user);
    await recompute(other);
    const othersBefore = await activityLoad(othersId);

    expect((await patchMe(user, { loadModel: 'nope' })).status).toBe(400);
    const switched = await patchMe(user, { loadModel: 'tss' });
    expect(switched.status).toBe(200);
    expect(switched.body.loadModel).toBe('tss');
    expect(await pendingFrom(user)).toBe('-infinity');
    expect(await pendingFrom(other)).toBeUndefined();

    expect(await recompute(user)).toBe(true);
    expect(await activityLoad(activityId)).toMatchObject({ load: 100, method: 'srpe_if' });
    expect(await workoutLoad(workoutId)).toEqual({ load: 100, model: 'tss' });
    expect(await seriesLoad(user, date)).toBe(200);
    // The other user keeps their model, loads and series.
    expect(await activityLoad(othersId)).toEqual(othersBefore);
    expect((await http(app).get('/v1/me').set('authorization', bearer(other))).body.loadModel).toBe('trimp');

    // Back to TRIMP^exp with a sex: the male coefficients.
    expect((await patchMe(user, { loadModel: 'trimp', sex: 'male' })).status).toBe(200);
    await recompute(user);
    expect((await activityLoad(activityId))!.load).toBeCloseTo(rpe8Hour(TRIMP_COEFFICIENTS.male), 6);
    expect((await workoutLoad(workoutId))!.load).toBeCloseTo(rpe8Hour(TRIMP_COEFFICIENTS.male), 6);
    expect(await seriesLoad(user, date)).toBeCloseTo(2 * rpe8Hour(TRIMP_COEFFICIENTS.male), 6);
  });

  it('rebuilds every stored load from its marker, idempotently, and leaves users without one alone', async () => {
    const user = await newUser();
    const other = await newUser();
    const date = daysAgo(3);
    const activityId = await push(user, 'activity', activityData({ startedAt: at(date, '07:00'), rpe: 8 }));
    const workoutId = await push(user, 'workout', workout(date));
    const othersId = await push(other, 'activity', activityData({ startedAt: at(date, '07:00'), rpe: 8 }));
    await recompute(user);
    await recompute(other);
    // Rows as the previous release left them: TSS values, the bare-array fingerprint, no workout model.
    for (const id of [activityId, othersId]) {
      await admin.execute(
        sql`update app.activity_load set load_value = 100, thresholds_version = '[]' where activity_id = ${id}`,
      );
    }
    await admin.execute(
      sql`update app.workout_load set load_value = 100, load_model = null where workout_id = ${workoutId}`,
    );
    await admin.execute(sql`insert into app.training_load_rebuild (user_id) values (${user.userId})`);

    const errors: unknown[] = [];
    expect(await recomputePendingLoads(worker, storage, (error) => errors.push(error))).toBeGreaterThan(0);
    expect(errors).toEqual([]);
    const marker = await admin.execute(sql`select from app.training_load_rebuild where user_id = ${user.userId}`);
    expect(marker.rows).toHaveLength(0);
    expect((await activityLoad(activityId))!.load).toBeCloseTo(rpe8Hour(), 6);
    expect((await workoutLoad(workoutId))!.load).toBeCloseTo(rpe8Hour(), 6);
    expect(await seriesLoad(user, date)).toBeCloseTo(2 * rpe8Hour(), 6);
    // Without a marker or a request, the other user's stale row stays until something asks for it.
    expect((await activityLoad(othersId))!.load).toBe(100);

    // Working a marker again gives the same rows.
    const before = await activityLoad(activityId);
    await admin.execute(sql`insert into app.training_load_rebuild (user_id) values (${user.userId})`);
    expect(await rebuildUserLoads(worker, storage, user.userId)).toBe(true);
    expect(await activityLoad(activityId)).toEqual(before);
    expect(await seriesLoad(user, date)).toBeCloseTo(2 * rpe8Hour(), 6);
    expect(await rebuildUserLoads(worker, storage, user.userId)).toBe(false);
  });

  it('turns a marker into a request from the start without health-data consent', async () => {
    const user = await newUser();
    await push(user, 'activity', activityData({ startedAt: at(daysAgo(4), '07:00'), rpe: 8 }));
    await recompute(user);
    const withdraw = { granted: false, source: 'ios' };
    expect(
      (await http(app).put('/v1/me/consents/health_data').set('authorization', bearer(user)).send(withdraw)).status,
    ).toBe(200);
    await admin.execute(sql`insert into app.training_load_rebuild (user_id) values (${user.userId})`);
    expect(await rebuildUserLoads(worker, storage, user.userId)).toBe(true);
    expect(await pendingFrom(user)).toBe('-infinity');
  });
});
