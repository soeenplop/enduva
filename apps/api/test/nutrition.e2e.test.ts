// Nutrition goal and daily targets (task 3.5) against the LOCAL Supabase stack: the goal's REST round trip, the
// targets from profile, body metrics and the day's training energy (activities and strength workouts), what is
// missing, the protein cap (#462) and the health-data consent.
import { randomUUID } from 'node:crypto';

import {
  consentVersions,
  NutritionGoal,
  type NutritionGoalData,
  NutritionTargets,
  SyncPushResponse,
} from '@enduva/contracts';
import { dailyTarget } from '@enduva/domain';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { activityData } from './activity-fixtures.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: nutrition e2e tests need `db:start` + `db:reset`');

const DAY = '2026-12-05';
const goalData = (overrides: Partial<NutritionGoalData> = {}): NutritionGoalData => ({
  goal: 'lose',
  paceKgPerWeek: 0.5,
  activityLevel: 'moderate',
  dynamicMode: 'full',
  trainingEnergyFactor: null,
  proteinGPerKg: null,
  fatShare: null,
  ...overrides,
});

describe.skipIf(auth === undefined)('nutrition goal and targets API (e2e, local Supabase)', () => {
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

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  async function setConsent(user: Session, granted: boolean) {
    const body = granted ? { granted, consentVersion: consentVersions.health_data } : { granted };
    const res = await http(app)
      .put('/v1/me/consents/health_data')
      .set('authorization', bearer(user))
      .send({ source: 'web', ...body });
    expect(res.status).toBe(200);
  }
  async function newUser(): Promise<Session> {
    const session = await createUser(auth!);
    created.push(session.userId);
    await setConsent(session, true);
    return session;
  }
  async function setProfile(user: Session) {
    const me = await http(app).get('/v1/me').set('authorization', bearer(user));
    const res = await http(app)
      .patch('/v1/me')
      .set('authorization', bearer(user))
      .set('if-match', me.headers.etag as string)
      .send({ sex: 'male', birthDate: '1990-06-15', heightCm: 180 });
    expect(res.status).toBe(200);
  }
  async function addWeight(user: Session, value: number, measuredAt: string, kind = 'weight') {
    const res = await http(app)
      .post('/v1/body-metrics')
      .set('authorization', bearer(user))
      .send({ kind, value, measuredAt, timeZone: 'Europe/Berlin', source: 'manual', externalId: null });
    expect(res.status).toBe(201);
  }
  const putGoal = (user: Session, data: unknown) =>
    http(app)
      .put('/v1/nutrition/goal')
      .set('authorization', bearer(user))
      .send(data as object);
  async function targets(user: Session, date = DAY): Promise<NutritionTargets> {
    const res = await http(app).get('/v1/nutrition/targets').query({ date }).set('authorization', bearer(user));
    expect(res.status).toBe(200);
    return NutritionTargets.parse(res.body);
  }
  async function push(user: Session, entity: string, payload: unknown) {
    const mutations = [{ mutationId: randomUUID(), entity, entityId: randomUUID(), op: 'upsert', payload }];
    const res = await http(app).post('/v1/sync/push').set('authorization', bearer(user)).send({ mutations });
    expect(SyncPushResponse.parse(res.body).results[0]!.status).toBe('applied');
  }

  it('stores, reads, replaces and removes the goal', async () => {
    const user = await newUser();
    expect((await http(app).get('/v1/nutrition/goal').set('authorization', bearer(user))).status).toBe(404);
    expect((await putGoal(user, { ...goalData(), paceKgPerWeek: 2 })).status).toBe(400);
    expect((await putGoal(user, { ...goalData(), extra: 1 })).status).toBe(400);

    const first = await putGoal(user, goalData());
    expect(first.status).toBe(200);
    expect(NutritionGoal.parse(first.body)).toMatchObject(goalData());
    const second = await putGoal(user, goalData({ goal: 'gain', paceKgPerWeek: 0.25, proteinGPerKg: 2.2 }));
    expect(NutritionGoal.parse(second.body)).toMatchObject({ goal: 'gain', proteinGPerKg: 2.2, fatShare: null });
    const read = await http(app).get('/v1/nutrition/goal').set('authorization', bearer(user));
    expect(read.body).toEqual(second.body);

    expect((await http(app).delete('/v1/nutrition/goal').set('authorization', bearer(user))).status).toBe(204);
    expect((await http(app).delete('/v1/nutrition/goal').set('authorization', bearer(user))).status).toBe(404);
  });

  it('lists what is missing until goal, profile and weight are set', async () => {
    const user = await newUser();
    expect(await targets(user)).toMatchObject({
      date: DAY,
      missing: ['goal', 'birth_date', 'height', 'weight'],
    });
    expect((await targets(user)).target).toBeUndefined();
    expect(await targets(user)).toMatchObject({});
    await putGoal(user, goalData());
    await setProfile(user);
    expect((await targets(user)).missing).toEqual(['weight']);
    // A weight measured after the day doesn't count for it.
    await addWeight(user, 80, '2026-12-06T07:00:00Z');
    expect((await targets(user)).missing).toEqual(['weight']);
    const next = await targets(user, '2026-12-06');
    expect(next).toMatchObject({ missing: [], weightKg: 80 });
    expect(next.target).toBeDefined();
  });

  it('changes the targets after a logged activity and workout', async () => {
    const user = await newUser();
    await setProfile(user);
    await putGoal(user, goalData());
    await addWeight(user, 80, '2026-12-01T07:00:00Z');
    await addWeight(user, 82, '2026-12-04T07:00:00Z');

    const before = await targets(user);
    const expected = dailyTarget(
      { sex: 'male', weightKg: 82, heightCm: 180, ageYears: 36 },
      { goal: 'lose', paceKgPerWeek: 0.5, activityLevel: 'moderate', dynamicMode: 'full' },
    );
    expect(before).toMatchObject({ weightKg: 82, bodyFatPercent: null, trainingSessions: 0 });
    expect(before.target).toMatchObject({
      totalKcal: Math.round(expected.totalKcal),
      trainingKcal: 0,
      trainingKcalAdded: 0,
      proteinCapped: false,
    });

    // 23:30 UTC is the next local day in Berlin: it doesn't count for DAY.
    await push(user, 'activity', activityData({ startedAt: `${DAY}T07:30:00.000Z`, energyKcal: 600 }));
    await push(user, 'activity', activityData({ startedAt: `${DAY}T23:30:00.000Z`, energyKcal: 999 }));
    const afterActivity = await targets(user);
    expect(afterActivity.trainingSessions).toBe(1);
    expect(afterActivity.target).toMatchObject({
      trainingKcal: 600,
      trainingKcalAdded: 600,
      totalKcal: before.target!.totalKcal + 600,
    });

    await push(user, 'workout', {
      routineId: null,
      title: 'Push day',
      startedAt: `${DAY}T17:00:00.000Z`,
      endedAt: `${DAY}T18:00:00.000Z`,
      timeZone: 'Europe/Berlin',
      notes: null,
      source: 'ios',
      recordingMode: 'phone_only',
      healthkitSaveOwner: 'none',
      healthkitStatus: null,
      healthkitWorkoutUuid: null,
      avgHeartRate: null,
      maxHeartRate: null,
      energyKcal: 250,
      rpe: 7,
    });
    const afterWorkout = await targets(user);
    expect(afterWorkout.trainingSessions).toBe(2);
    expect(afterWorkout.target).toMatchObject({ trainingKcal: 850, totalKcal: before.target!.totalKcal + 850 });

    // Partial mode adds the factor's share; body fat switches BMR to Katch–McArdle.
    await putGoal(user, goalData({ dynamicMode: 'partial', trainingEnergyFactor: 0.4 }));
    await addWeight(user, 20, '2026-12-04T07:05:00Z', 'body_fat');
    const partial = await targets(user);
    expect(partial.bodyFatPercent).toBe(20);
    expect(partial.target!.trainingKcalAdded).toBe(340);
    expect(partial.target!.bmrKcal).toBe(Math.round(370 + 21.6 * 82 * 0.8));
    // The reported parts add up exactly, and the macros stay within the total.
    const { totalKcal, baseKcal, trainingKcalAdded, proteinG, fatG, carbsG } = partial.target!;
    expect(totalKcal).toBe(baseKcal + trainingKcalAdded);
    expect(proteinG * 4 + fatG * 9 + carbsG * 4).toBeLessThanOrEqual(totalKcal);
  });

  it('counts a HealthKit workout stored as both an activity and a strength workout once, as the workout', async () => {
    const user = await newUser();
    await setProfile(user);
    await putGoal(user, goalData());
    await addWeight(user, 80, '2026-12-01T07:00:00Z');
    const uuid = randomUUID();
    await push(user, 'workout', {
      routineId: null,
      title: 'Legs',
      startedAt: `${DAY}T17:00:00.000Z`,
      endedAt: `${DAY}T18:00:00.000Z`,
      timeZone: 'Europe/Berlin',
      notes: null,
      source: 'watch',
      recordingMode: 'watch_only',
      healthkitSaveOwner: 'watch',
      healthkitStatus: 'saved',
      healthkitWorkoutUuid: uuid,
      avgHeartRate: null,
      maxHeartRate: null,
      energyKcal: 300,
      rpe: 7,
    });
    await push(
      user,
      'activity',
      activityData({ startedAt: `${DAY}T17:00:00.000Z`, energyKcal: 320, externalId: uuid.toUpperCase() }),
    );
    const day = await targets(user);
    expect(day.trainingSessions).toBe(1);
    expect(day.target).toMatchObject({ trainingKcal: 300, trainingKcalAdded: 300 });
  });

  it('caps a protein target above the kcal target (#462)', async () => {
    const user = await newUser();
    await setProfile(user);
    await addWeight(user, 400, '2026-12-01T07:00:00Z');
    await putGoal(user, goalData({ activityLevel: 'sedentary', dynamicMode: 'off', proteinGPerKg: 4 }));
    const { target } = await targets(user);
    expect(target!.proteinCapped).toBe(true);
    expect(target!.proteinG * 4 + target!.fatG * 9 + target!.carbsG * 4).toBeLessThanOrEqual(target!.totalKcal);
  });

  it('needs the health-data consent for the targets and setting the goal', async () => {
    const user = await newUser();
    await putGoal(user, goalData());
    await setConsent(user, false);
    const res = await http(app).get('/v1/nutrition/targets').query({ date: DAY }).set('authorization', bearer(user));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('consent_required');
    expect((await putGoal(user, goalData())).status).toBe(403);
    expect((await http(app).get('/v1/nutrition/goal').set('authorization', bearer(user))).status).toBe(200);
    expect((await http(app).delete('/v1/nutrition/goal').set('authorization', bearer(user))).status).toBe(204);
  });

  it('refuses an invalid date', async () => {
    const user = await newUser();
    const res = await http(app)
      .get('/v1/nutrition/targets')
      .query({ date: '2026-13-01' })
      .set('authorization', bearer(user));
    expect(res.status).toBe(400);
  });
});
