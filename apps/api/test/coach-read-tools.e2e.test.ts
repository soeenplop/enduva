// The coach's read tools (#629, #622) against the LOCAL Supabase stack, with a scripted model: every tool returns the
// user's own data with real dates and ids, never another user's, never notes, descriptions, routes or a custom
// medication's name; without the AI nutrition consent no nutrition data reaches the model; and results are bounded.
import { randomUUID } from 'node:crypto';

import { CoachReply, type ConsentPurpose, consentVersions, SyncPushResponse } from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { addDays } from '../src/ai/coach/results.js';
import { COACH_TOOLS } from '../src/ai/coach/turn.js';
import { activityData } from './activity-fixtures.js';
import { fixtureModels } from './ai-fixtures.js';
import { type CoachStep, scriptedCoachModel } from './coach-model.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: coach read tools e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
/** Free text that must never reach the model. */
const SECRET = 'zzsecret';

const coach = scriptedCoachModel();
type Result = Record<string, any>;

describe.skipIf(auth === undefined)('coach read tools (e2e, local Supabase)', () => {
  let senders: NestExpressApplication[] = [];
  let app: NestExpressApplication;
  let sent = 0;
  let admin: Database;
  const users: string[] = [];
  let benchId: string;
  let benchName: string;
  /** The profile time zone's today and yesterday. */
  let today: string;
  let yesterday: string;

  /** The user with data, and one with the same consents and none. */
  let owner: Session;
  let other: Session;
  let ids: {
    run: string;
    ride: string;
    workout: string;
    customExercise: string;
    routine: string;
    dish: string;
    session: string;
  };

  beforeAll(async () => {
    if (auth === undefined) return;
    const env = testEnv({
      DATABASE_URL: LOCAL_POOLER_URL,
      AUTH_ISSUER: auth.issuer,
      PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
      AI_DAILY_QUOTA: '100',
    });
    senders = await Promise.all([1, 2, 3].map(() => createTestApp(env, { models: fixtureModels(coach.model) })));
    app = senders[0]!;
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    const { rows } = await admin.execute<{ id: string; name: string; today: string }>(
      sql`select e.id, t.name, (now() at time zone 'Europe/Berlin')::date::text as today
          from app.exercises e join app.exercise_translations t on t.exercise_id = e.id and t.locale = 'de'
          where e.owner_user_id is null and t.name = 'Bankdrücken mit Langhantel (mittlerer Griff)'`,
    );
    benchId = rows[0]!.id;
    benchName = rows[0]!.name;
    today = rows[0]!.today;
    yesterday = addDays(today, -1);
    other = await newUser('health_data', 'ai_coach', 'ai_nutrition');
    owner = await newUser('health_data', 'ai_coach', 'ai_nutrition');
    ids = await seed(owner);
  }, 60_000);

  afterAll(async () => {
    await Promise.all(senders.map((s) => s.close()));
    await admin?.$client.end();
    await Promise.allSettled(users.map((userId) => deleteUser(auth!, userId)));
  });

  const as = (user: Session) => ({ authorization: `Bearer ${user.accessToken}` });
  async function consent(user: Session, purpose: ConsentPurpose, granted: boolean) {
    const body = granted
      ? { granted, consentVersion: consentVersions[purpose], source: 'web' }
      : { granted, source: 'web' };
    expect((await http(app).put(`/v1/me/consents/${purpose}`).set(as(user)).send(body)).status).toBe(200);
  }
  async function newUser(...purposes: ConsentPurpose[]): Promise<Session> {
    const session = await createUser(auth!);
    users.push(session.userId);
    for (const purpose of purposes) await consent(session, purpose, true);
    return session;
  }
  async function write(user: Session, method: 'post' | 'put', path: string, body: object): Promise<any> {
    const res = await http(app)[method](path).set(as(user)).send(body);
    expect(res.status, `${path} ${JSON.stringify(res.body)}`).toBeLessThan(300);
    return res.body;
  }
  async function push(user: Session, items: { entity: string; id?: string; payload: object }[]) {
    const mutations = items.map(({ entity, id = randomUUID(), payload }) => ({
      mutationId: randomUUID(),
      entity,
      entityId: id,
      op: 'upsert',
      payload,
    }));
    const { results } = SyncPushResponse.parse(await write(user, 'post', '/v1/sync/push', { mutations }));
    expect(results.map((r) => r.status)).toEqual(items.map(() => 'applied'));
    return mutations.map((m) => m.entityId);
  }

  /** A finished workout: `sets` sets of each exercise. */
  async function pushWorkout(user: Session, at: string, title: string, exercises: string[], kg: number, sets = 3) {
    const workoutId = randomUUID();
    const started = Date.parse(at);
    const rows = exercises.map((exerciseId, i) => ({ id: randomUUID(), exerciseId, sortOrder: i }));
    await push(user, [
      {
        entity: 'workout',
        id: workoutId,
        payload: {
          routineId: null,
          title,
          startedAt: at,
          endedAt: new Date(started + 3_600_000).toISOString(),
          timeZone: 'Europe/Berlin',
          notes: SECRET,
          source: 'web',
          recordingMode: 'none',
          healthkitSaveOwner: 'none',
          energyKcal: 417,
          rpe: 8,
        },
      },
      ...rows.map((row) => ({
        entity: 'workout_exercise',
        id: row.id,
        payload: { workoutId, exerciseId: row.exerciseId, sortOrder: row.sortOrder, notes: SECRET },
      })),
      ...rows.flatMap((row) =>
        Array.from({ length: sets }, (_, i) => ({
          entity: 'workout_set',
          payload: {
            workoutExerciseId: row.id,
            sortOrder: i,
            kind: 'normal',
            weightKg: kg,
            reps: 5,
            completedAt: new Date(started + (i + 1) * 180_000).toISOString(),
          },
        })),
      ),
    ]);
    return workoutId;
  }

  async function seed(user: Session): Promise<typeof ids> {
    const me = await http(app).get('/v1/me').set(as(user));
    const patched = await http(app)
      .patch('/v1/me')
      .set({ ...as(user), 'if-match': me.headers['etag']! })
      .send({ sex: 'male', birthDate: '1990-06-15', heightCm: 180 });
    expect(patched.status).toBe(200);

    // 23:30 UTC the day before yesterday is already yesterday in Berlin.
    const lateRun = `${addDays(today, -2)}T23:30:00.000Z`;
    const [run, ride] = await push(user, [
      {
        entity: 'activity',
        payload: activityData({
          sport: 'run',
          title: 'Tempo am See',
          description: SECRET,
          privateNotes: SECRET,
          startedAt: lateRun,
          timeZone: 'Europe/Berlin',
          durationS: 3000,
          movingTimeS: 3000,
          distanceM: 10_000,
          avgSpeedMps: 10_000 / 3000,
          avgHeartRate: 152,
          energyKcal: 731,
          laps: Array.from({ length: 40 }, (_, i) => ({
            index: i,
            kind: 'device_lap' as const,
            startOffsetS: i * 75,
            durationS: 75,
            distanceM: 250,
            avgHeartRate: 150,
            avgSpeedMps: 10_000 / 3000,
          })),
        }),
      },
      {
        entity: 'activity',
        payload: activityData({
          sport: 'ride',
          title: 'Feierabendrunde',
          startedAt: `${addDays(today, -10)}T16:00:00.000Z`,
          durationS: 3600,
          movingTimeS: 3600,
          distanceM: 30_000,
          avgSpeedMps: 30_000 / 3600,
          laps: [],
        }),
      },
    ]);
    const { id: customExercise }: { id: string } = await write(user, 'post', '/v1/exercises', {
      locale: 'de',
      name: 'Omas Kettlebell-Zug',
      type: 'weight_reps',
      equipment: 'kettlebell',
      primaryMuscles: ['lats'],
      secondaryMuscles: [],
      mechanic: null,
      force: null,
    });
    await pushWorkout(user, `${addDays(today, -8)}T17:00:00.000Z`, 'Push A', [benchId], 80);
    const workout = await pushWorkout(
      user,
      `${addDays(today, -3)}T17:00:00.000Z`,
      'Push B',
      [benchId, customExercise],
      85,
      10,
    );
    const { id: routine } = await write(user, 'post', '/v1/routines', {
      folderId: null,
      name: 'Oberkörper',
      notes: SECRET,
      sortOrder: 0,
      exercises: [
        {
          exerciseId: benchId,
          supersetGroup: null,
          restS: 120,
          notes: SECRET,
          sets: [{ kind: 'normal', reps: 5, repsMax: 8, weightKg: 82.5, durationS: null, distanceM: null, rpe: null }],
        },
      ],
    });
    const plan = await write(user, 'post', '/v1/plans', {
      name: 'Halbmarathon',
      goal: 'Unter 1:45',
      focus: 'hybrid',
      startDate: addDays(today, -7),
      endDate: addDays(today, 60),
      sessions: [
        { date: today, kind: 'strength', title: 'Oberkörper schwer', notes: SECRET, routineId: routine },
        {
          date: addDays(today, 1),
          kind: 'endurance',
          sport: 'run',
          title: 'Lockerer Lauf',
          notes: SECRET,
          targets: { durationS: 2700, zone: 2 },
        },
        { date: addDays(today, 30), kind: 'rest' },
      ],
    });

    await write(user, 'post', '/v1/body-metrics', {
      kind: 'weight',
      value: 80,
      measuredAt: `${addDays(today, -5)}T06:00:00.000Z`,
      timeZone: 'Europe/Berlin',
      source: 'manual',
      externalId: null,
    });
    await write(user, 'put', '/v1/nutrition/goal', {
      goal: 'lose',
      paceKgPerWeek: 0.5,
      activitySource: 'estimate',
      activityLevel: 'moderate',
      proteinGPerKg: 2,
      fatShare: 0.3,
    });
    await write(user, 'post', '/v1/nutrition/medications', {
      substance: 'other',
      customSubstance: SECRET,
      doseAmount: 1,
      doseUnit: 'mg',
      frequency: 'weekly',
      startDate: addDays(today, -20),
      endDate: null,
      effect: 'none',
      effectValue: null,
    });
    const entry = (date: string, name: string, protein: number) => ({
      date,
      meal: 'lunch',
      foodSource: null,
      foodRef: null,
      name,
      amount: 300,
      amountUnit: 'g',
      servingUnit: null,
      servingCount: null,
      nutrients: { energyKcal: 600, protein, carbohydrate: 50, fat: 20 },
      source: 'manual',
    });
    await write(user, 'post', '/v1/diary/entries', entry(today, 'Skyr-Bowl', 60));
    await write(user, 'post', '/v1/diary/entries', entry(yesterday, 'Linsencurry', 40));
    const dish = await write(user, 'post', '/v1/dishes', {
      recipeId: null,
      name: 'Chili',
      cookedOn: today,
      servings: 4,
      totalGrams: null,
      finished: false,
      ingredients: [
        {
          foodSource: null,
          foodRef: null,
          name: 'Bohnen',
          amount: 400,
          amountUnit: 'g',
          nutrients: { energyKcal: 400 },
        },
      ],
    });
    return {
      run: run!,
      ride: ride!,
      workout,
      customExercise,
      routine,
      dish: dish['id'],
      session: plan['sessions'][0].id,
    };
  }

  async function send(user: Session, steps: CoachStep[]) {
    coach.script = steps;
    coach.seen.length = 0;
    const res = await http(senders[sent++ % senders.length]!)
      .post('/v1/ai/coach/messages')
      .set(as(user))
      .send({ text: 'Frage' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(coach.script).toEqual([]);
    return CoachReply.parse(res.body);
  }
  /** One turn that makes `calls` in one step, and what each returned. */
  async function look(user: Session, ...calls: [tool: string, input?: object][]): Promise<Result[]> {
    await send(user, [{ tools: calls.map(([tool, input = {}]) => ({ tool, input: () => input })) }, { text: 'Ok.' }]);
    const { results, prompt } = coach.seen.at(-1)!;
    expect(prompt).not.toContain(SECRET);
    return results.map((r) => (r as { value: Result }).value);
  }

  it('gives the overview with its legend, including nutrition', async () => {
    const [overview] = await look(owner, ['get_overview']);
    expect(overview).toMatchObject({
      truncated: false,
      sports: { sports: expect.arrayContaining([expect.objectContaining({ sport: 'run' })]) },
      strength: { workoutsRecent: 2 },
      body: { latestWeight: { kg: 80 }, goal: { type: 'lose', paceKgPerWeek: 0.5 } },
      medication: [{ substance: 'other' }],
    });
    expect(overview!['legend']).toContain('ctl (fitness)');
    expect(overview!['nutrition'].days).toHaveLength(2);
  });

  it('lists activities by local day and sport, and shows one in detail', async () => {
    const [all, runs, day, before, detail] = await look(
      owner,
      ['list_activities'],
      ['list_activities', { sport: 'run' }],
      ['list_activities', { from: yesterday, to: yesterday }],
      ['list_activities', { to: addDays(today, -20) }],
      ['get_activity', { id: ids.run }],
    );
    expect(all!['activities'].map((a: Result) => a['id'])).toEqual([ids.run, ids.ride]);
    expect(all!['activities'][1]).toMatchObject({ title: 'Feierabendrunde', speedKmh: 30 });
    expect(runs).toMatchObject({
      activities: [{ id: ids.run, date: yesterday, title: 'Tempo am See', pace: '5:00 min/km', avgHeartRate: 152 }],
      truncated: false,
    });
    expect(day!['activities'].map((a: Result) => a['id'])).toEqual([ids.run]);
    expect(before).toEqual({ activities: [], truncated: false });
    expect(detail).toMatchObject({
      id: ids.run,
      date: yesterday,
      title: 'Tempo am See',
      pace: '5:00 min/km',
      energyKcal: 731,
    });
    // 40 laps, 30 shown.
    expect(detail!['deviceLaps']).toHaveLength(30);
    expect(detail!['truncated']).toBe(true);
  });

  it('lists workouts, shows one with its sets, and finds an exercise’s progress by name', async () => {
    const [list, detail, german, english, custom, unknown] = await look(
      owner,
      ['list_workouts', { from: addDays(today, -5), to: today }],
      ['get_workout', { id: ids.workout }],
      ['get_exercise_progress', { name: 'Bankdrücken' }],
      ['get_exercise_progress', { name: 'bench press' }],
      ['get_exercise_progress', { name: 'kettlebell-zug' }],
      ['get_exercise_progress', { name: 'gibtesnicht' }],
    );
    expect(list).toMatchObject({
      workouts: [{ id: ids.workout, date: addDays(today, -3), title: 'Push B', workingSets: 20, durationMin: 60 }],
      truncated: false,
    });
    expect(detail).toMatchObject({
      title: 'Push B',
      energyKcal: 417,
      exercises: [
        { exerciseId: benchId, name: benchName, topWeightKg: 85, previous: [{ daysAgo: 5, topWeightKg: 80 }] },
        { exerciseId: ids.customExercise, name: 'Omas Kettlebell-Zug' },
      ],
      // 10 sets each, 8 shown.
      truncated: true,
    });
    expect(german).toMatchObject({
      exerciseId: benchId,
      name: benchName,
      workoutsTotal: 2,
      workouts: [
        { workoutId: ids.workout, date: addDays(today, -3), topWeightKg: 85 },
        { date: addDays(today, -8), topWeightKg: 80 },
      ],
    });
    expect(german!['records']).toContainEqual(expect.objectContaining({ kind: 'max_weight', value: 85 }));
    // Many library exercises match; the rest is listed, bounded.
    expect(german!['otherMatches']).toHaveLength(8);
    expect(german!['truncated']).toBe(true);
    expect(english!['exerciseId']).toBe(benchId);
    expect(custom).toMatchObject({ name: 'Omas Kettlebell-Zug', workoutsTotal: 1 });
    expect(unknown!['error']).toMatch(/No exercise matches/);
  });

  it('lists routines and planned sessions with their status', async () => {
    const [list, routine, plan, month] = await look(
      owner,
      ['list_routines'],
      ['get_routine', { id: ids.routine }],
      ['get_planned_sessions'],
      ['get_planned_sessions', { from: addDays(today, 20), to: addDays(today, 40) }],
    );
    expect(list).toEqual({
      routines: [{ id: ids.routine, name: 'Oberkörper', exercises: 1, sets: 1 }],
      truncated: false,
    });
    expect(routine).toMatchObject({
      name: 'Oberkörper',
      exercises: [{ name: benchName, restS: 120, sets: [{ kind: 'normal', reps: 5, repsMax: 8, weightKg: 82.5 }] }],
    });
    expect(plan).toMatchObject({
      from: today,
      to: addDays(today, 13),
      plans: [{ name: 'Halbmarathon', goal: 'Unter 1:45', status: 'active' }],
      sessions: [
        { id: ids.session, date: today, title: 'Oberkörper schwer', status: 'planned', routineId: ids.routine },
        { title: 'Lockerer Lauf', sport: 'run', targets: { durationS: 2700, zone: 2 } },
      ],
      truncated: false,
    });
    expect(month!['sessions']).toMatchObject([{ kind: 'rest' }]);
  });

  it('gives a day’s targets, what is logged and what is left, and a range’s daily totals', async () => {
    const [day, range, tooLong] = await look(
      owner,
      ['get_nutrition_days', { from: today, to: today }],
      ['get_nutrition_days', { from: addDays(today, -6), to: today }],
      ['get_nutrition_days', { from: addDays(today, -40), to: today }],
    );
    // 2 g per kg of 80 kg.
    expect(day).toMatchObject({
      days: [
        {
          date: today,
          entries: 1,
          logged: { energyKcal: 600, protein: 60 },
          target: { protein: 160 },
          left: { protein: 100 },
        },
      ],
    });
    expect(day!['days'][0]).not.toHaveProperty('missingForTarget');
    expect(day!['days'][0]).not.toHaveProperty('unknown');
    expect(day!['days'][0].left.energyKcal).toBe(day!['days'][0].target.energyKcal - 600);
    expect(range!['days'].map((d: Result) => d['entries'])).toEqual([0, 0, 0, 0, 0, 1, 1]);
    // The weight came five days ago: earlier days have no target, and say why.
    expect(range!['days'][0]).toMatchObject({ target: null, missingForTarget: [expect.any(String)] });
    expect(range!['averageOfLoggedDays']).toMatchObject({ days: 2, protein: 50 });
    // Every entry knows its nutrients, so the average names none as unknown.
    expect(range!['averageOfLoggedDays']).not.toHaveProperty('unknown');
    expect(tooLong).toEqual({ error: 'At most 31 days at a time' });
  });

  it('names a nutrient as unknown in the average when one logged day misses it (#630)', async () => {
    const user = await newUser('health_data', 'ai_coach', 'ai_nutrition');
    await admin.transaction(async (tx) => {
      await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: user.userId })}, true)`);
      await tx.execute(
        sql`insert into app.diary_entries (id, user_id, date, meal, name, nutrients, source) values
            (gen_random_uuid(), ${user.userId}, ${yesterday}::date, 'lunch', 'Full',
             '{"energyKcal": 500, "protein": 30, "carbohydrate": 60, "fat": 15}'::jsonb, 'manual'),
            (gen_random_uuid(), ${user.userId}, ${today}::date, 'lunch', 'No fat',
             '{"energyKcal": 300, "protein": 20, "carbohydrate": 40}'::jsonb, 'manual')`,
      );
    });
    const [range] = await look(user, ['get_nutrition_days', { from: yesterday, to: today }]);
    expect(range!['days'][0]).not.toHaveProperty('unknown');
    expect(range!['days'][1]).toMatchObject({ unknown: ['fat'] });
    expect(range!['averageOfLoggedDays']).toMatchObject({ days: 2, protein: 25, unknown: ['fat'] });
  });

  it('never shows another user’s data', async () => {
    const before = await look(
      other,
      ['get_overview'],
      ['list_activities'],
      ['get_activity', { id: ids.run }],
      ['list_workouts'],
      ['get_workout', { id: ids.workout }],
      ['get_exercise_progress', { exerciseId: benchId }],
      ['get_exercise_progress', { exerciseId: ids.customExercise }],
      ['get_exercise_progress', { name: 'Omas Kettlebell-Zug' }],
      ['list_routines'],
      ['get_routine', { id: ids.routine }],
      ['get_planned_sessions'],
      ['get_nutrition_days', { from: yesterday, to: today }],
      ['get_dish', { id: ids.dish }],
      ['find_exercises', { names: ['Omas Kettlebell-Zug'] }],
    );
    const [overview, activities, activity, workouts, workout, bench, custom, customName] = before;
    expect(Object.keys(overview!).toSorted()).toEqual(['legend', 'truncated']);
    expect(activities!['activities']).toEqual([]);
    expect(activity).toEqual({ error: 'No such activity' });
    expect(workouts!['workouts']).toEqual([]);
    expect(workout).toEqual({ error: 'No such finished workout' });
    expect(bench).toMatchObject({ workoutsTotal: 0, workouts: [], records: [] });
    expect(custom).toEqual({ error: 'No such exercise' });
    expect(customName!['error']).toMatch(/No exercise matches/);
    const [routines, routine, plan, nutrition, dish, found] = before.slice(8);
    expect(routines!['routines']).toEqual([]);
    expect(routine).toEqual({ error: 'No such routine' });
    expect(plan).toMatchObject({ plans: [], sessions: [] });
    expect(nutrition).toMatchObject({
      days: [
        { entries: 0, target: null, left: null },
        { entries: 0, target: null, left: null },
      ],
      averageOfLoggedDays: null,
    });
    expect(dish).toEqual({ error: 'No such dish' });
    expect(JSON.stringify(found!['results'][0].matches)).not.toContain(ids.customExercise);
    // Every read tool without its own nutrition consent was asked (the writes: coach-strength-tools.e2e.test.ts).
    const asked = coach.seen.at(-1)!.prompt;
    const reads = COACH_TOOLS.filter((t) => t.consent === undefined && /^(get|list|find)_/.test(t.name));
    for (const tool of reads) expect(asked).toContain(`"${tool.name}"`);
  });

  it('bounds lists and returns a short summary of a write, while the card stays complete', async () => {
    const user = await newUser('health_data', 'ai_coach', 'ai_nutrition');
    await admin.transaction(async (tx) => {
      await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: user.userId })}, true)`);
      await tx.execute(
        sql`insert into app.diary_entries (id, user_id, date, meal, name, nutrients, source)
            select gen_random_uuid(), ${user.userId}, ${today}::date, 'lunch', 'Snack ' || i,
                   '{"energyKcal": 10, "protein": 1}'::jsonb, 'manual' from generate_series(1, 60) i`,
      );
      await tx.execute(
        sql`insert into app.activities (id, user_id, sport, started_at, time_zone, duration_s, source)
            select gen_random_uuid(), ${user.userId}, 'run', now() - make_interval(days => i), 'Europe/Berlin', 60,
                   'manual' from generate_series(1, 35) i`,
      );
    });
    const { reply } = await send(user, [
      {
        tools: [
          { tool: 'get_diary_day', input: () => ({ date: today }) },
          { tool: 'list_activities', input: () => ({}) },
          { tool: 'get_nutrition_days', input: () => ({ from: today, to: today }) },
          {
            tool: 'log_estimate',
            input: () => ({
              date: today,
              meal: 'lunch',
              name: 'Apfel',
              estimate: { energyKcal: 80, protein: 0, carbohydrate: 20, fat: 0 },
            }),
          },
        ],
      },
      { text: 'Eingetragen.' },
    ]);
    const [diary, activities, nutrition, logged] = coach.seen
      .at(-1)!
      .results.map((r) => (r as { value: Result }).value);
    expect(diary!['entries']).toHaveLength(50);
    expect(diary).toMatchObject({ truncated: true, totals: { energyKcal: 600 } });
    expect(activities!['activities']).toHaveLength(30);
    expect(activities!['truncated']).toBe(true);
    // The entries know no carbohydrate or fat.
    expect(nutrition!['days'][0]).toMatchObject({ logged: { protein: 60 }, unknown: ['carbohydrate', 'fat'] });
    expect(logged).toMatchObject({
      action: 'created',
      meal: 'lunch',
      entries: [{ name: 'Apfel' }],
      mealTotals: { energyKcal: 680 },
    });
    expect(logged!['entries']).toHaveLength(1);
    expect(reply.cards[0]!.meal!.items).toHaveLength(61);
  });

  // Last: it withdraws the owner's nutrition consent.
  it('uses the training data without the AI nutrition consent, and hides every nutrition part', async () => {
    await consent(owner, 'ai_nutrition', false);
    const [overview, activities, nutrition, run, workout] = await look(
      owner,
      ['get_overview'],
      ['list_activities'],
      ['get_nutrition_days', { from: today, to: today }],
      ['get_activity', { id: ids.run }],
      ['get_workout', { id: ids.workout }],
    );
    expect(overview).toMatchObject({ strength: { workoutsRecent: 2 }, body: { latestWeight: { kg: 80 } } });
    for (const block of ['nutrition', 'activeEnergy', 'medication']) expect(overview).not.toHaveProperty(block);
    expect(overview!['body']).not.toHaveProperty('goal');
    expect(activities!['activities']).toHaveLength(2);
    expect(run).toMatchObject({ title: 'Tempo am See' });
    expect(workout).toMatchObject({ title: 'Push B' });
    expect(JSON.stringify([activities, nutrition, run, workout])).not.toContain('energyKcal');
    const { tools, prompt } = coach.seen[0]!;
    expect(tools).toContain('get_overview');
    expect(tools).not.toContain('get_nutrition_days');
    expect(prompt).not.toContain('Skyr');
    const { rows } = await admin.execute<{ nutrition: boolean }>(
      sql`select nutrition from app.coach_messages where user_id = ${owner.userId} order by created_at desc limit 1`,
    );
    expect(rows[0]!.nutrition).toBe(false);
  });
});
