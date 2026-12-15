// Nutrition goal and daily targets (task 3.5) against the LOCAL Supabase stack: the goal's REST round trip, the
// targets from profile, body metrics and the estimated or measured activity energy (#496), what is missing, the
// protein cap (#462) and the health-data consent.
import { randomUUID } from 'node:crypto';

import {
  consentVersions,
  MedicationPeriod,
  MedicationPeriodList,
  type MedicationPeriodData,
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
const periodData = (overrides: Partial<MedicationPeriodData> = {}): MedicationPeriodData => ({
  substance: 'semaglutide',
  customSubstance: null,
  startDate: '2026-11-01',
  endDate: null,
  doseAmount: 0.25,
  doseUnit: 'mg',
  frequency: 'weekly',
  effect: 'fixed',
  effectValue: -300,
  ...overrides,
});
const goalData = (overrides: Partial<NutritionGoalData> = {}): NutritionGoalData => ({
  goal: 'lose',
  paceKgPerWeek: 0.5,
  activitySource: 'measure',
  activityLevel: 'moderate',
  activeEnergyShare: 0.5,
  activeEnergyWindowDays: 3,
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
  async function setProfile(user: Session, profile: { birthDate?: string; heightCm?: number } = {}) {
    const me = await http(app).get('/v1/me').set('authorization', bearer(user));
    const res = await http(app)
      .patch('/v1/me')
      .set('authorization', bearer(user))
      .set('if-match', me.headers.etag as string)
      .send({ sex: 'male', birthDate: '1990-06-15', heightCm: 180, ...profile });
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
  const putActive = (user: Session, days: unknown) =>
    http(app).put('/v1/nutrition/active-energy').set('authorization', bearer(user)).send({ days });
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
    expect((await putGoal(user, goalData({ activeEnergyShare: 0.75 }))).status).toBe(400);
    expect((await putGoal(user, goalData({ activeEnergyWindowDays: 8 }))).status).toBe(400);

    const first = await putGoal(user, goalData());
    expect(first.status).toBe(200);
    expect(NutritionGoal.parse(first.body)).toMatchObject(goalData());
    // Left out, the share and the window take their defaults.
    const {
      activeEnergyShare: _share,
      activeEnergyWindowDays: _days,
      ...withoutMeasure
    } = goalData({
      goal: 'gain',
      paceKgPerWeek: 0.25,
      proteinGPerKg: 2.2,
    });
    const second = await putGoal(user, withoutMeasure);
    expect(NutritionGoal.parse(second.body)).toMatchObject({
      goal: 'gain',
      proteinGPerKg: 2.2,
      fatShare: null,
      activeEnergyShare: 0.7,
      activeEnergyWindowDays: 7,
    });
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

  it('estimates from the activity level and ignores workouts', async () => {
    const user = await newUser();
    await setProfile(user);
    await putGoal(user, goalData({ activitySource: 'estimate' }));
    await addWeight(user, 80, '2026-12-01T07:00:00Z');
    await addWeight(user, 82, '2026-12-04T07:00:00Z');
    await putActive(user, [{ date: DAY, kcal: 900 }]);
    await push(user, 'activity', activityData({ startedAt: `${DAY}T07:30:00.000Z`, energyKcal: 600 }));

    const day = await targets(user);
    const expected = dailyTarget(
      { sex: 'male', weightKg: 82, heightCm: 180, ageYears: 36 },
      { goal: 'lose', paceKgPerWeek: 0.5, activitySource: 'estimate', activityLevel: 'moderate' },
    );
    expect(day).toMatchObject({ weightKg: 82, bodyFatPercent: null });
    expect(day.activeEnergy).toBeUndefined();
    expect(day.target).toMatchObject({
      totalKcal: Math.round(expected.totalKcal),
      tdeeKcal: Math.round(expected.tdeeKcal),
      medicationKcal: 0,
      proteinCapped: false,
      baseKcal: Math.round(expected.totalKcal),
      trainingKcal: 0,
      trainingKcalAdded: 0,
    });
    // The breakdown (#654): BMR 1770, × 1.55, − 550 kcal for 0.5 kg/week, above the floor.
    expect(day.target?.breakdown).toEqual({
      bmr: {
        formula: 'mifflin_st_jeor',
        sex: 'male',
        weightKg: 82,
        heightCm: 180,
        ageYears: 36,
        bodyFatPercent: null,
      },
      activity: {
        source: 'estimate',
        level: 'moderate',
        basis: 'bmr',
        basisKcal: 1770,
        factor: 1.55,
        addedKcal: Math.round(1770 * 1.55) - 1770,
      },
      goal: { goal: 'lose', paceKgPerWeek: 0.5, kcal: -550 },
      floor: { kcal: 1770, addedKcal: 0 },
    });
  });

  it('explains a target the floor raised and the medication changed (#654)', async () => {
    const user = await newUser();
    await setProfile(user);
    await putGoal(user, goalData({ activitySource: 'estimate', activityLevel: 'sedentary' }));
    await addWeight(user, 82, '2026-12-01T07:00:00Z');
    await addWeight(user, 18, '2026-12-01T07:00:00Z', 'body_fat');

    const { target } = await targets(user);
    // Katch–McArdle: 370 + 21.6 · 82 · 0.82 = 1822.4; × 1.2 = 2186.9; − 550 = 1636.9 is below BMR, so the floor holds.
    expect(target).toMatchObject({ totalKcal: 1822, bmrKcal: 1822, tdeeKcal: 2187, medicationKcal: 0 });
    expect(target?.breakdown).toMatchObject({
      bmr: { formula: 'katch_mcardle', bodyFatPercent: 18 },
      activity: { basisKcal: 1822, factor: 1.2, addedKcal: 365 },
      goal: { kcal: -550 },
      floor: { kcal: 1822, addedKcal: 185 },
    });
    const { tdeeKcal, medicationKcal, totalKcal, breakdown } = target!;
    expect(breakdown.activity.basisKcal + breakdown.activity.addedKcal).toBe(tdeeKcal);
    expect(tdeeKcal + breakdown.goal.kcal + breakdown.floor.addedKcal + medicationKcal).toBe(totalKcal);

    expect((await postPeriod(user, periodData({ effect: 'fixed', effectValue: 200 }))).status).toBe(201);
    const medicated = (await targets(user)).target!;
    expect(medicated).toMatchObject({ totalKcal: 2022, medicationKcal: 200 });
    expect(medicated.breakdown.floor.addedKcal).toBe(185);
  });

  it('never shows a negative floor step when the floor raised the target by less than the rounding (#655)', async () => {
    const user = await newUser();
    await setProfile(user, { birthDate: '1991-06-15', heightCm: 182 });
    await putGoal(user, goalData({ paceKgPerWeek: 0.273, activitySource: 'estimate', activityLevel: 'sedentary' }));
    await addWeight(user, 53.38, '2026-12-01T07:00:00Z');

    // TDEE 1801.56 − 300.30 = 1501.26, raised to the floor of 1501.30: rounded, 1802 − 300 would need a −1 floor step.
    const { tdeeKcal, totalKcal, breakdown } = (await targets(user)).target!;
    expect({ tdeeKcal, totalKcal }).toEqual({ tdeeKcal: 1802, totalKcal: 1501 });
    expect(breakdown.goal.kcal).toBe(-301);
    expect(breakdown.floor.addedKcal).toBe(0);
    expect(tdeeKcal + breakdown.goal.kcal + breakdown.floor.addedKcal).toBe(totalKcal);
  });

  it('stores daily active energy and measures the target from its window average', async () => {
    const user = await newUser();
    await setProfile(user);
    await putGoal(user, goalData({ goal: 'maintain' }));
    await addWeight(user, 80, '2026-12-01T07:00:00Z');

    // No data yet: BMR × 1.2.
    const none = await targets(user);
    expect(none.activeEnergy).toEqual({
      windowDays: 3,
      daysWithData: 0,
      todayKcal: null,
      averageKcal: null,
      share: 0.5,
      creditedKcal: 0,
    });
    expect(none.target!.tdeeKcal).toBe(Math.round(none.target!.bmrKcal * 1.2));

    // DAY and the day before; 2026-12-02 is outside the 3-day window, 2026-12-03 has no data and counts as 0.
    expect(
      (
        await putActive(user, [
          { date: DAY, kcal: 400 },
          { date: '2026-12-04', kcal: 800 },
        ])
      ).status,
    ).toBe(204);
    expect((await putActive(user, [{ date: '2026-12-02', kcal: 5000 }])).status).toBe(204);
    const measured = await targets(user);
    expect(measured.activeEnergy).toEqual({
      windowDays: 3,
      daysWithData: 2,
      todayKcal: 400,
      averageKcal: 400,
      share: 0.5,
      creditedKcal: 200,
    });
    expect(measured.target!.tdeeKcal).toBe(measured.target!.bmrKcal + 200);
    expect(measured.target!.totalKcal).toBe(measured.target!.tdeeKcal);
    // The deprecated fields installed app builds still require are still sent and add up (#515).
    expect(measured.trainingSessions).toBe(0);
    expect(measured.target).toMatchObject({ trainingKcal: 400, trainingKcalAdded: 200 });
    expect(measured.target!.baseKcal! + measured.target!.trainingKcalAdded!).toBe(measured.target!.totalKcal);

    // Today's running total is replaced; a 1-day window uses only today.
    await putActive(user, [{ date: DAY, kcal: 1000 }]);
    await putGoal(user, goalData({ goal: 'maintain', activeEnergyWindowDays: 1, activeEnergyShare: 1 }));
    const today = await targets(user);
    expect(today.activeEnergy).toMatchObject({ windowDays: 1, daysWithData: 1, todayKcal: 1000, creditedKcal: 1000 });
    expect(today.target!.totalKcal).toBe(today.target!.bmrKcal + 1000);
    const { proteinG, fatG, carbsG, totalKcal } = today.target!;
    expect(proteinG * 4 + fatG * 9 + carbsG * 4).toBeLessThanOrEqual(totalKcal);
  });

  it('averages only completed resting days in the prior week and preserves them on legacy uploads', async () => {
    const user = await newUser();
    await setProfile(user);
    await putGoal(user, goalData({ goal: 'maintain', activeEnergyWindowDays: 1 }));
    await addWeight(user, 80, '2026-12-01T07:00:00Z');
    expect(
      (
        await putActive(user, [
          { date: DAY, kcal: 600, restingKcal: 900 },
          { date: '2026-12-04', kcal: 400, restingKcal: 2000 },
          { date: '2026-11-28', kcal: 500, restingKcal: 2200 },
          { date: '2026-11-27', kcal: 300, restingKcal: 3000 },
        ])
      ).status,
    ).toBe(204);
    await putActive(user, [{ date: '2026-12-04', kcal: 450 }]);
    expect((await targets(user)).target).toMatchObject({
      restingKcal: 2100,
      tdeeKcal: 2400,
      breakdown: { activity: { source: 'measure', level: null, basis: 'resting', basisKcal: 2100, addedKcal: 300 } },
    });
    expect((await putActive(user, [{ date: DAY, kcal: 200, restingKcal: 0 }])).status).toBe(400);
    expect(
      (
        await putActive(user, [
          { date: '2026-12-04', clearResting: true },
          { date: '2026-11-28', clearResting: true },
          { date: '2026-12-03', restingKcal: 2050 },
        ])
      ).status,
    ).toBe(204);
    expect((await targets(user)).target).toMatchObject({ restingKcal: 2050, tdeeKcal: 2350 });
    expect((await putActive(user, [{ date: '2026-12-03', clearResting: true }])).status).toBe(204);
    expect((await targets(user)).target?.restingKcal).toBeUndefined();
  });

  it('refuses invalid active energy and keeps it per user', async () => {
    const user = await newUser();
    const other = await newUser();
    expect((await putActive(user, [])).status).toBe(400);
    expect((await putActive(user, [{ date: DAY, kcal: -1 }])).status).toBe(400);
    expect((await putActive(user, [{ date: DAY, kcal: 20001 }])).status).toBe(400);
    expect((await putActive(user, [{ date: '2026-13-01', kcal: 10 }])).status).toBe(400);
    // Dates Postgres can't take, or far from now, are refused instead of failing in the database.
    expect((await putActive(user, [{ date: '0000-01-01', kcal: 10 }])).status).toBe(400);
    expect((await putActive(user, [{ date: '1999-12-31', kcal: 10 }])).status).toBe(400);
    const nextWeek = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    expect((await putActive(user, [{ date: nextWeek, kcal: 10 }])).status).toBe(400);
    expect(
      (
        await putActive(user, [
          { date: DAY, kcal: 1 },
          { date: DAY, kcal: 2 },
        ])
      ).status,
    ).toBe(400);

    await putActive(user, [{ date: DAY, kcal: 700 }]);
    await setProfile(other);
    await addWeight(other, 80, '2026-12-01T07:00:00Z');
    await putGoal(other, goalData());
    expect((await targets(other)).activeEnergy).toMatchObject({ daysWithData: 0 });
  });

  it('caps a protein target above the kcal target (#462)', async () => {
    const user = await newUser();
    await setProfile(user);
    await addWeight(user, 400, '2026-12-01T07:00:00Z');
    await putGoal(user, goalData({ activityLevel: 'sedentary', activitySource: 'estimate', proteinGPerKg: 4 }));
    const { target } = await targets(user);
    expect(target!.proteinCapped).toBe(true);
    expect(target!.proteinG * 4 + target!.fatG * 9 + target!.carbsG * 4).toBeLessThanOrEqual(target!.totalKcal);
  });

  it('needs the health-data consent for the targets, reading and setting the goal and storing active energy', async () => {
    const user = await newUser();
    await putGoal(user, goalData());
    await setConsent(user, false);
    expect((await putActive(user, [{ date: DAY, kcal: 500 }])).status).toBe(403);
    const res = await http(app).get('/v1/nutrition/targets').query({ date: DAY }).set('authorization', bearer(user));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('consent_required');
    expect((await putGoal(user, goalData())).status).toBe(403);
    const goal = await http(app).get('/v1/nutrition/goal').set('authorization', bearer(user));
    expect([goal.status, goal.body.code]).toEqual([403, 'consent_required']);
    expect((await http(app).delete('/v1/nutrition/goal').set('authorization', bearer(user))).status).toBe(204);
  });

  const medications = (user: Session) => http(app).get('/v1/nutrition/medications').set('authorization', bearer(user));
  const postPeriod = (user: Session, data: unknown) =>
    http(app)
      .post('/v1/nutrition/medications')
      .set('authorization', bearer(user))
      .send(data as object);
  const putPeriod = (user: Session, id: string, data: unknown) =>
    http(app)
      .put(`/v1/nutrition/medications/${id}`)
      .set('authorization', bearer(user))
      .send(data as object);
  const deletePeriod = (user: Session, id: string) =>
    http(app).delete(`/v1/nutrition/medications/${id}`).set('authorization', bearer(user));

  it('stores, lists, replaces and removes medication periods, each user only their own (#488)', async () => {
    const user = await newUser();
    const other = await newUser();
    expect(MedicationPeriodList.parse((await medications(user)).body).items).toEqual([]);
    for (const invalid of [
      periodData({ substance: 'other' }),
      periodData({ customSubstance: 'Orlistat' }),
      periodData({ endDate: '2026-10-31' }),
      periodData({ effect: 'none' }),
      periodData({ effect: 'percent', effectValue: -60 }),
      periodData({ effectValue: null }),
      periodData({ doseAmount: 0 }),
      { ...periodData(), extra: 1 },
    ])
      expect((await postPeriod(user, invalid)).status, JSON.stringify(invalid)).toBe(400);

    const created = await postPeriod(user, periodData());
    expect(created.status).toBe(201);
    const first = MedicationPeriod.parse(created.body);
    expect(first).toMatchObject(periodData());
    const custom = MedicationPeriod.parse(
      (
        await postPeriod(
          user,
          periodData({
            substance: 'other',
            customSubstance: ' Orforglipron ',
            startDate: '2026-11-29',
            effect: 'none',
            effectValue: null,
            frequency: 'daily',
            doseAmount: 12,
          }),
        )
      ).body,
    );
    expect(custom.customSubstance).toBe('Orforglipron');
    expect(MedicationPeriodList.parse((await medications(user)).body).items.map((p) => p.id)).toEqual([
      custom.id,
      first.id,
    ]);

    // Ending the first period on the day before the second starts.
    const ended = await putPeriod(user, first.id, periodData({ endDate: '2026-11-28' }));
    expect(ended.status).toBe(200);
    expect(MedicationPeriod.parse(ended.body)).toMatchObject({ id: first.id, endDate: '2026-11-28' });

    // Another user can neither see, change nor remove them.
    expect(MedicationPeriodList.parse((await medications(other)).body).items).toEqual([]);
    expect((await putPeriod(other, first.id, periodData())).status).toBe(404);
    expect((await deletePeriod(other, first.id)).status).toBe(404);
    expect((await putPeriod(user, 'not-a-uuid', periodData())).status).toBe(400);

    expect((await deletePeriod(user, custom.id)).status).toBe(204);
    expect((await deletePeriod(user, custom.id)).status).toBe(404);
    expect(MedicationPeriodList.parse((await medications(user)).body).items).toEqual([
      MedicationPeriod.parse(ended.body),
    ]);
  });

  it('applies the medication period active on the day to the targets, above the floor (#488)', async () => {
    const user = await newUser();
    await setProfile(user);
    await putGoal(user, goalData({ activitySource: 'estimate' }));
    await addWeight(user, 80, '2026-12-01T07:00:00Z');
    const plain = await targets(user);
    expect(plain.medication).toBeUndefined();
    expect(plain.target!.medicationKcal).toBe(0);

    const first = MedicationPeriod.parse((await postPeriod(user, periodData({ endDate: '2026-12-04' }))).body);
    // The dose change starts on DAY: from then on its effect applies.
    const second = MedicationPeriod.parse(
      (await postPeriod(user, periodData({ startDate: DAY, doseAmount: 0.5, effect: 'percent', effectValue: -10 })))
        .body,
    );
    const before = await targets(user, '2026-12-04');
    expect(before.medication?.id).toBe(first.id);
    expect(before.target!.medicationKcal).toBe(-300);
    const day = await targets(user);
    expect(day.medication?.id).toBe(second.id);
    // −10 % of the unrounded target, rounded: within 1 kcal of 10 % of the rounded one.
    expect(Math.abs(day.target!.medicationKcal + plain.target!.totalKcal * 0.1)).toBeLessThanOrEqual(1);
    expect(day.target!.totalKcal).toBe(plain.target!.totalKcal + day.target!.medicationKcal);

    // A large reduction stops at the floor (BMR for this man).
    await putPeriod(user, second.id, periodData({ startDate: DAY, effect: 'fixed', effectValue: -1500 }));
    const floored = await targets(user);
    expect(floored.target!.totalKcal).toBe(floored.target!.bmrKcal);
    expect(floored.target!.medicationKcal).toBe(floored.target!.bmrKcal - plain.target!.totalKcal);

    // Only tracked: no change.
    await putPeriod(user, second.id, periodData({ startDate: DAY, effect: 'none', effectValue: null }));
    expect((await targets(user)).target).toEqual(plain.target);
  });

  it('needs the health-data consent to list, add or change a medication period, not to remove one', async () => {
    const user = await newUser();
    const period = MedicationPeriod.parse((await postPeriod(user, periodData())).body);
    await setConsent(user, false);
    const res = await postPeriod(user, periodData());
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('consent_required');
    expect((await putPeriod(user, period.id, periodData())).status).toBe(403);
    const list = await medications(user);
    expect([list.status, list.body.code]).toEqual([403, 'consent_required']);
    expect((await deletePeriod(user, period.id)).status).toBe(204);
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
