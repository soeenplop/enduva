// Weekly summary (task 4.7) against the LOCAL Supabase stack: a fixture week (Monday 2026-11-02 to Sunday 2026-11-08)
// with a plan, two synced runs that complete its sessions, a strength workout, two diary days and the load series is
// summarised; the week-start setting moves the week; another user sees none of it; the consent and the query are
// checked.
import { randomUUID } from 'node:crypto';

import {
  type ActivityData,
  consentVersions,
  type PlanCreate,
  SyncPushResponse,
  TrainingPlanDetail,
  WeeklySummary,
} from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { activityData } from './activity-fixtures.js';
import {
  ADMIN_URL,
  API_URL,
  localAuth,
  newUser as createUser,
  removeTestUser,
  type Session,
} from './local-supabase.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: weekly summary e2e tests need `db:start` + `db:reset`');

const run = (date: string, title: string) => ({
  date,
  sortOrder: 0,
  kind: 'endurance' as const,
  sport: 'run' as const,
  title,
  notes: null,
  targets: { durationS: 3600, distanceM: null, zone: 2, workout: null },
  routineId: null,
});
const PLAN: PlanCreate = {
  name: 'Fixture block',
  goal: null,
  focus: 'endurance',
  startDate: '2026-11-02',
  endDate: '2026-11-15',
  sessions: [run('2026-11-02', 'Easy run'), run('2026-11-05', 'Tempo run'), run('2026-11-07', 'Long run')],
};

describe.skipIf(auth === undefined)('weekly summary (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let admin: Database;
  const users: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    app = await createTestApp(testEnv({ DATABASE_URL: API_URL, AUTH_ISSUER: auth.issuer }));
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
  });

  afterAll(async () => {
    await app?.close();
    await Promise.allSettled(users.map((userId) => removeTestUser(auth!, userId)));
    await admin?.$client.end();
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  async function newUser(consent = true): Promise<Session> {
    const session = await createUser(auth!);
    users.push(session.userId);
    if (consent) {
      const res = await http(app)
        .put('/v1/me/consents/health_data')
        .set('authorization', bearer(session))
        .send({ granted: true, consentVersion: consentVersions.health_data, source: 'web' });
      expect(res.status).toBe(200);
    }
    return session;
  }
  const summary = (user: Session, week?: string) =>
    http(app)
      .get('/v1/summaries/weekly')
      .query(week === undefined ? {} : { week })
      .set('authorization', bearer(user));
  async function pushActivity(user: Session, overrides: Partial<ActivityData>): Promise<void> {
    const mutation = {
      mutationId: randomUUID(),
      entity: 'activity',
      entityId: randomUUID(),
      op: 'upsert',
      payload: activityData(overrides),
    };
    const res = await http(app)
      .post('/v1/sync/push')
      .set('authorization', bearer(user))
      .send({ mutations: [mutation] });
    expect(res.status).toBe(200);
    expect(SyncPushResponse.parse(res.body).results[0]!.status).toBe('applied');
  }
  const runOn = (user: Session, date: string, durationS: number, distanceM: number, rpe: number) =>
    pushActivity(user, {
      startedAt: `${date}T11:00:00.000Z`,
      timeZone: 'Europe/Berlin',
      durationS,
      movingTimeS: durationS,
      distanceM,
      rpe,
    });

  /** The fixture week's records that aren't written through the API, as the migration role. */
  async function seedWeek(userId: string, planId: string): Promise<void> {
    await admin.transaction(async (tx) => {
      await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId })}, true)`);
      await tx.execute(
        sql`update app.planned_sessions set status = 'skipped' where plan_id = ${planId} and date = '2026-11-07'`,
      );
      // A finished 50-minute strength workout: a warm-up set and three working sets of 100 kg × 5.
      const [workout, exercise] = [randomUUID(), randomUUID()];
      await tx.execute(
        sql`insert into app.workouts (id, user_id, title, started_at, ended_at, time_zone, source, recording_mode,
              healthkit_save_owner, rpe)
            values (${workout}, ${userId}, 'Squat day', '2026-11-04T17:00:00Z', '2026-11-04T17:50:00Z', 'Europe/Berlin',
              'web', 'none', 'none', 8)`,
      );
      await tx.execute(
        sql`insert into app.workout_exercises (id, user_id, workout_id, exercise_id, sort_order)
            values (${exercise}, ${userId}, ${workout}, gen_random_uuid(), 0)`,
      );
      for (const [i, kind, kg] of [
        [0, 'warmup', 40],
        [1, 'normal', 100],
        [2, 'normal', 100],
        [3, 'normal', 100],
      ] as const) {
        await tx.execute(
          sql`insert into app.workout_sets (id, user_id, workout_exercise_id, sort_order, kind, weight_kg, reps,
                completed_at)
              values (gen_random_uuid(), ${userId}, ${exercise}, ${i}, ${kind}, ${kg}, 5, '2026-11-04T17:10:00Z')`,
        );
      }
      // Two logged days; Sunday the 1st (the week before) doesn't count.
      for (const [date, meal, kcal, protein] of [
        ['2026-11-01', 'dinner', 900, 40],
        ['2026-11-03', 'breakfast', 600, 30],
        ['2026-11-03', 'dinner', 1400, 70],
        ['2026-11-06', 'lunch', 2200, 120],
      ] as const) {
        const nutrients = JSON.stringify({ energyKcal: kcal, protein, carbohydrate: 100, fat: 50 });
        await tx.execute(
          sql`insert into app.diary_entries (id, user_id, date, meal, name, amount, amount_unit, nutrients, source)
              values (gen_random_uuid(), ${userId}, ${date}, ${meal}, 'Meal', 1, 'g', ${nutrients}::jsonb, 'manual')`,
        );
      }
    });
    // The load series, as the recompute job would write it.
    await admin.execute(
      sql`insert into app.daily_training_load (user_id, date, load, ctl, atl, tsb)
          values (${userId}, '2026-11-01', 0, 40, 38, 2), (${userId}, '2026-11-08', 0, 43.25, 50, -6.5)
          on conflict do nothing`,
    );
  }

  it('summarises the fixture week', async () => {
    const user = await newUser();
    const res = await http(app).post('/v1/plans').set('authorization', bearer(user)).send(PLAN);
    expect(res.status).toBe(201);
    const plan = TrainingPlanDetail.parse(res.body);
    await runOn(user, '2026-11-02', 3000, 9000, 5);
    await runOn(user, '2026-11-05', 3600, 11_000, 7);
    // The week after: not counted.
    await runOn(user, '2026-11-09', 1800, 5000, 4);
    await seedWeek(user.userId, plan.id);

    const got = await summary(user, '2026-11-05');
    expect(got.status).toBe(200);
    expect(got.headers['cache-control']).toBe('no-store');
    const body = WeeklySummary.parse(got.body);
    expect(body).toMatchObject({
      weekStart: '2026-11-02',
      weekEnd: '2026-11-08',
      complete: true,
      training: {
        plan: { planned: 3, done: 2, skipped: 1, open: 0, completionPercent: 67 },
        sessions: 3,
        trainingDays: ['2026-11-02', '2026-11-04', '2026-11-05'],
        durationS: 3000 + 3600 + 3000,
        distanceM: 20_000,
        averageRpe: 6.7,
        rpeRatings: 3,
        sports: [{ sport: 'run', sessions: 2, durationS: 6600, distanceM: 20_000 }],
        strength: { workouts: 1, durationS: 3000, workingSets: 3, volumeKg: 1500 },
        fitness: { ctl: 43.3, ctlChange: 3.3, tsb: -6.5 },
      },
      nutrition: {
        daysLogged: 2,
        averageIntake: { kcal: 2100, proteinG: 110, carbsG: 150, fatG: 75 },
        // No nutrition goal: nothing to compare with.
        averageTarget: null,
        daysWithTarget: 0,
        daysOnTarget: 0,
      },
      highlights: ['few_days_logged'],
    });

    // Any day of the week gives the same week; a Sunday week start moves it.
    expect(WeeklySummary.parse((await summary(user, '2026-11-08')).body).weekStart).toBe('2026-11-02');
    const profile = await http(app).get('/v1/me').set('authorization', bearer(user));
    const saved = await http(app)
      .patch('/v1/me')
      .set('authorization', bearer(user))
      .set('If-Match', profile.headers.etag!)
      .send({ preferences: { weekStart: 7, units: 'metric', waterMl: 0 } });
    expect(saved.status).toBe(200);
    const sunday = WeeklySummary.parse((await summary(user, '2026-11-05')).body);
    expect(sunday).toMatchObject({ weekStart: '2026-11-01', weekEnd: '2026-11-07' });
    expect(sunday.nutrition.daysLogged).toBe(3);

    // Another user's week is empty.
    const other = WeeklySummary.parse((await summary(await newUser(), '2026-11-05')).body);
    expect(other.training).toMatchObject({ plan: null, sessions: 0, trainingDays: [], fitness: null });
    expect(other.nutrition.daysLogged).toBe(0);
    expect(other.highlights).toEqual(['no_training', 'no_nutrition']);
  });

  it('defaults to the last complete week', async () => {
    const user = await newUser();
    const body = WeeklySummary.parse((await summary(user)).body);
    expect(body.complete).toBe(true);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
    expect(body.weekEnd < today).toBe(true);
    expect(Date.parse(today) - Date.parse(body.weekEnd)).toBeLessThanOrEqual(7 * 86_400_000);
  });

  it('needs the consent and a valid week', async () => {
    expect((await summary(await newUser(false), '2026-11-05')).status).toBe(403);
    const user = await newUser();
    expect((await summary(user, '2026-11-31')).status).toBe(400);
    expect((await summary(user, '9999-12-31')).status).toBe(400);
    expect((await summary(user, '1999-12-31')).status).toBe(400);
    expect((await http(app).get('/v1/summaries/weekly?foo=1').set('authorization', bearer(user))).status).toBe(400);
    expect((await http(app).get('/v1/summaries/weekly')).status).toBe(401);
  });
});
