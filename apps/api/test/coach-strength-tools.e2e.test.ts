// The coach's strength writes (#86 phase 2, ADR-0011) against the LOCAL Supabase stack, with a scripted model: routines
// and workouts are created, changed and deleted with a card, without the nutrition consent; an undo restores every row
// of a workout or none; load, records and plan completion follow; fields the model can't see are kept; a running
// workout and another account's rows are out of reach.
import {
  type CoachCard,
  CoachReply,
  consentVersions,
  type ExerciseProgress,
  type Routine,
  SyncPushResponse,
  type Workout,
} from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { addDays } from '../src/ai/coach/results.js';
import { fixtureModels } from './ai-fixtures.js';
import { type CoachStep, scriptedCoachModel } from './coach-model.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: coach strength e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const SECRET = 'geheime Notiz';
const coach = scriptedCoachModel();

describe.skipIf(auth === undefined)('coach strength tools (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  /** Instances to send messages through in turn, so the per-IP throttle (10 a minute) doesn't decide. */
  let senders: NestExpressApplication[] = [];
  let sent = 0;
  let admin: Database;
  const users: string[] = [];
  let bench: string;
  let squat: string;
  let today: string;
  let yesterday: string;

  beforeAll(async () => {
    if (auth === undefined) return;
    const env = testEnv({
      DATABASE_URL: LOCAL_POOLER_URL,
      AUTH_ISSUER: auth.issuer,
      PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
      AI_DAILY_QUOTA: '100',
    });
    senders = await Promise.all([1, 2, 3, 4].map(() => createTestApp(env, { models: fixtureModels(coach.model) })));
    app = senders[0]!;
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    const { rows } = await admin.execute<{ id: string; name: string; today: string }>(
      sql`select e.id, t.name, (now() at time zone 'Europe/Berlin')::date::text as today
          from app.exercises e join app.exercise_translations t on t.exercise_id = e.id and t.locale = 'en'
          where e.owner_user_id is null and t.name in ('Barbell Bench Press - Medium Grip', 'Barbell Squat')
          order by t.name`,
    );
    [bench, squat] = rows.map((r) => r.id) as [string, string];
    today = rows[0]!.today;
    yesterday = addDays(today, -1);
  }, 60_000);

  afterAll(async () => {
    await Promise.all(senders.map((s) => s.close()));
    await admin?.$client.end();
    await Promise.allSettled(users.map((userId) => deleteUser(auth!, userId)));
  });

  beforeEach(() => {
    coach.script = [];
    coach.seen.length = 0;
  });

  const as = (user: Session) => ({ authorization: `Bearer ${user.accessToken}` });
  /** Training consents only: the strength tools must not need `ai_nutrition`. */
  async function newUser(): Promise<Session> {
    const session = await createUser(auth!);
    users.push(session.userId);
    for (const purpose of ['health_data', 'ai_coach'] as const) {
      const body = { granted: true, consentVersion: consentVersions[purpose], source: 'web' };
      expect((await http(app).put(`/v1/me/consents/${purpose}`).set(as(session)).send(body)).status).toBe(200);
    }
    return session;
  }
  async function send(user: Session, steps: CoachStep[]): Promise<CoachCard[]> {
    coach.script = [...steps, { text: 'Erledigt.' }];
    const res = await http(senders[sent++ % senders.length]!)
      .post('/v1/ai/coach/messages')
      .set(as(user))
      .send({ text: 'Mach das.' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(coach.script).toEqual([]);
    return CoachReply.parse(res.body).reply.cards;
  }
  /** One tool call: its cards, and what the model got back. */
  async function call(user: Session, tool: string, input: object) {
    const cards = await send(user, [{ tool, input: () => input }]);
    const result = (coach.seen.at(-1)!.results.at(-1) as { value: any }).value;
    return { card: cards[0]!, cards, result };
  }
  const undo = (user: Session, card: CoachCard) => http(app).post(`/v1/ai/coach/changes/${card.id}/undo`).set(as(user));
  const get = async <T>(user: Session, path: string): Promise<T> => {
    const res = await http(app).get(path).set(as(user));
    expect(res.status, `${path} ${JSON.stringify(res.body)}`).toBe(200);
    return res.body as T;
  };
  const workout = (user: Session, id: string) => get<Workout>(user, `/v1/workouts/${id}`);
  const status = async (user: Session, path: string) => (await http(app).get(path).set(as(user))).status;
  const records = async (user: Session, exerciseId: string) =>
    Object.fromEntries(
      (await get<ExerciseProgress>(user, `/v1/exercises/${exerciseId}/progress`)).records.map((r) => [r.kind, r.value]),
    );
  const load = async (id: string) =>
    (
      await admin.execute<{ load: number | null; date: string }>(
        sql`select load_value::float8 as load, local_date::text as date from app.workout_load where workout_id = ${id}`,
      )
    ).rows[0];
  async function push(
    user: Session,
    items: { entity: string; id?: string; op?: string; baseVersion?: number; payload?: object }[],
  ) {
    const mutations = items.map(({ id = randomUUID(), op = 'upsert', ...rest }) => ({
      mutationId: randomUUID(),
      entityId: id,
      op,
      ...rest,
    }));
    const res = await http(app).post('/v1/sync/push').set(as(user)).send({ mutations });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(SyncPushResponse.parse(res.body).results.map((r) => r.status)).toEqual(items.map(() => 'applied'));
    return mutations.map((m) => m.entityId);
  }
  const workoutPayload = (fields: object = {}) => ({
    routineId: null,
    title: 'Drücken',
    startedAt: `${yesterday}T10:00:00.000Z`,
    endedAt: `${yesterday}T11:00:00.000Z`,
    timeZone: 'Europe/Berlin',
    notes: SECRET,
    source: 'ios',
    recordingMode: 'phone_only',
    healthkitSaveOwner: 'iphone',
    energyKcal: 417,
    rpe: 8,
    ...fields,
  });
  /** A workout from the phone: bench with a warm-up and two working sets in a superset with squats, all with notes. */
  async function phoneWorkout(user: Session, fields: object = {}) {
    const id = randomUUID();
    const [benchRow, squatRow] = [randomUUID(), randomUUID()];
    const set = (workoutExerciseId: string, sortOrder: number, rest: object) => ({
      entity: 'workout_set',
      payload: {
        workoutExerciseId,
        sortOrder,
        kind: 'normal',
        reps: 5,
        completedAt: `${yesterday}T10:${20 + sortOrder}:00.000Z`,
        ...rest,
      },
    });
    const exercise = (rowId: string, exerciseId: string, sortOrder: number) => ({
      entity: 'workout_exercise',
      id: rowId,
      payload: { workoutId: id, exerciseId, sortOrder, supersetGroup: 1, notes: SECRET },
    });
    await push(user, [
      { entity: 'workout', id, payload: workoutPayload(fields) },
      exercise(benchRow, bench, 0),
      exercise(squatRow, squat, 1),
      set(benchRow, 0, { kind: 'warmup', weightKg: 40 }),
      set(benchRow, 1, { weightKg: 80, rir: 2 }),
      set(benchRow, 2, { weightKg: 80, rir: 1 }),
      set(squatRow, 0, { weightKg: 100 }),
    ]);
    return id;
  }
  const revisionOf = async (user: Session, id: string): Promise<string> =>
    (await call(user, 'get_workout', { id, forUpdate: true })).result.revision;
  /** A workout's content, without the versions a write bumps. */
  const content = (w: Workout) => JSON.parse(JSON.stringify(w, (key, v) => (key === 'version' ? undefined : v)));

  it('finds exercises by name in both languages, and close ones when no name has all the words', async () => {
    const user = await newUser();
    const { result } = await call(user, 'find_exercises', {
      names: ['Bankdrücken', 'barbell squat', 'Bankdrücken Quatschwort', 'xyzzy'],
    });
    const [press, squats, close, none] = result.results;
    expect(press.matches.length).toBeGreaterThan(1);
    expect(press.matches[0].name).toMatch(/Bankdrücken/);
    expect(press).not.toHaveProperty('close');
    expect(squats.matches.map((m: { exerciseId: string }) => m.exerciseId)).toContain(squat);
    expect(close).toMatchObject({ close: true });
    expect(close.matches[0].name).toMatch(/Bankdrücken/);
    expect(none).toEqual({ name: 'xyzzy', matches: [] });
  });

  it('logs a described workout with its load and records, and undoes it as a whole', async () => {
    const user = await newUser();
    const { card, result } = await call(user, 'log_workout', {
      title: 'Bankdrücken',
      date: yesterday,
      rpe: 7,
      exercises: [{ exerciseId: bench, sets: [{ count: 3, reps: 8, weightKg: 80 }] }],
    });
    expect(card).toMatchObject({
      kind: 'workout',
      action: 'created',
      workout: {
        title: 'Bankdrücken',
        date: yesterday,
        durationMin: 10,
        volumeKg: 1920,
        rpe: 7,
        exercises: [{ name: expect.any(String), sets: [{ count: 3, kind: 'normal', reps: 8, weightKg: 80 }] }],
      },
    });
    expect(result).toMatchObject({ action: 'created', volumeKg: 1920, assumed: ['startTime', 'durationMin'] });
    const id = card.workout!.workoutId;
    const stored = await workout(user, id);
    expect(stored).toMatchObject({ source: 'web', recordingMode: 'none', healthkitSaveOwner: 'none', rpe: 7 });
    expect(stored.exercises[0]!.sets.map((s) => s.completedAt)).toEqual(Array(3).fill(stored.endedAt));
    expect(await records(user, bench)).toMatchObject({ max_weight: 80, max_reps: 8 });
    expect(await load(id)).toMatchObject({ load: expect.any(Number), date: yesterday });

    const undone = await undo(user, card);
    expect(undone.status).toBe(200);
    expect(await status(user, `/v1/workouts/${id}`)).toBe(404);
    expect(await records(user, bench)).toEqual({});
    const { rows } = await admin.execute(
      sql`select 1 from app.workout_exercises where workout_id = ${id} and deleted_at is null
          union all select 1 from app.workout_sets s join app.workout_exercises e on e.id = s.workout_exercise_id
                    where e.workout_id = ${id} and s.deleted_at is null`,
    );
    expect(rows).toEqual([]);
  });

  it('logs a workout of today as just finished, and refuses one in the future', async () => {
    const user = await newUser();
    const exercises = [{ exerciseId: bench, sets: [{ reps: 8 }] }];
    const { card } = await call(user, 'log_workout', { title: 'Heute', date: today, exercises });
    const stored = await workout(user, card.workout!.workoutId);
    expect(Math.abs(Date.parse(stored.endedAt!) - Date.now())).toBeLessThan(60_000);
    const future = await call(user, 'log_workout', { title: 'Morgen', date: addDays(today, 1), exercises });
    expect(future.cards).toEqual([]);
    expect(future.result.error).toMatch(/future/);
    const unknown = await call(user, 'log_workout', {
      title: 'X',
      date: yesterday,
      exercises: [{ exerciseId: randomUUID(), sets: [{ reps: 8 }] }],
    });
    expect(unknown.result.error).toMatch(/No such exercise/);
  });

  it('corrects a workout, keeps what the model can’t see, and restores every row on undo', async () => {
    const user = await newUser();
    const id = await phoneWorkout(user);
    const before = await workout(user, id);
    const view = await call(user, 'get_workout', { id, forUpdate: true });
    expect(view.result.exercises).toMatchObject([
      { index: 0, exerciseId: bench, sets: [{ kind: 'warmup' }, { weightKg: 80, rir: 2 }, { index: 2, rir: 1 }] },
      { index: 1, exerciseId: squat, sets: [{ weightKg: 100 }] },
    ]);
    expect(coach.seen.map((s) => s.prompt).join()).not.toContain(SECRET);

    // Bench: the second working set was 85 kg, plus one more; the squats are dropped. And it was a day earlier.
    const { card } = await call(user, 'update_workout', {
      id,
      revision: view.result.revision,
      removeExercises: [1],
      date: addDays(yesterday, -1),
      exercises: [
        {
          existing: 0,
          sets: [{ existing: 0 }, { existing: 1 }, { existing: 2, weightKg: 85 }, { reps: 4, weightKg: 85 }],
        },
      ],
    });
    expect(card).toMatchObject({
      action: 'updated',
      workout: {
        date: addDays(yesterday, -1),
        volumeKg: 1165,
        exercises: [
          {
            sets: [{ count: 1, kind: 'warmup' }, { count: 1, weightKg: 80 }, { count: 1, weightKg: 85 }, { reps: 4 }],
          },
        ],
      },
    });
    const after = await workout(user, id);
    expect(after).toMatchObject({ notes: SECRET, energyKcal: 417, source: 'ios', healthkitSaveOwner: 'iphone' });
    expect(after.exercises).toMatchObject([{ notes: SECRET, supersetGroup: 1, exerciseId: bench }]);
    expect(after.exercises[0]!.sets[2]).toMatchObject({ weightKg: 85, rir: 1 });
    expect(
      Date.parse(before.exercises[0]!.sets[1]!.completedAt!) - Date.parse(after.exercises[0]!.sets[1]!.completedAt!),
    ).toBe(86_400_000);
    expect(await records(user, bench)).toMatchObject({ max_weight: 85 });
    expect(await records(user, squat)).toEqual({});
    expect((await load(id))!.date).toBe(addDays(yesterday, -1));

    expect((await undo(user, card)).status).toBe(200);
    expect(content(await workout(user, id))).toEqual(content(before));
    expect(await records(user, bench)).toMatchObject({ max_weight: 80 });
    expect(await records(user, squat)).toMatchObject({ max_weight: 100 });
    expect((await load(id))!.date).toBe(yesterday);
  });

  it('refuses a list that silently drops or rewrites rows, or that refers to an older state', async () => {
    const user = await newUser();
    const id = await phoneWorkout(user);
    const before = await workout(user, id);
    const revision = await revisionOf(user, id);
    const kept = { existing: 1 };
    for (const [input, error] of [
      // The visible sets written as new ones, and the exercise itself.
      [
        { revision, exercises: [{ existing: 0, sets: [{ reps: 5, weightKg: 85 }] }, kept] },
        /set at index 0 is missing/,
      ],
      [{ revision, exercises: [{ exerciseId: bench, sets: [{ reps: 5 }] }, kept] }, /exercise at index 0 is missing/],
      [{ revision, exercises: [{ existing: 0 }, kept], removeExercises: [1] }, /both kept and/],
      [{ exercises: [{ existing: 0 }, kept] }, /Read it again/],
    ] as const)
      expect((await call(user, 'update_workout', { id, ...input })).result.error).toMatch(error);

    const { id: setId, version, ...set } = before.exercises[0]!.sets[0]!;
    await push(user, [
      {
        entity: 'workout_set',
        id: setId,
        baseVersion: version,
        payload: { ...set, workoutExerciseId: before.exercises[0]!.id, completedAt: null },
      },
    ]);
    const stale = await call(user, 'update_workout', { id, revision, exercises: [{ existing: 0 }, kept] });
    expect(stale.result.error).toMatch(/Read it again/);

    // An exercise logged without sets has no set to remove (#632).
    await push(user, [
      { entity: 'workout_exercise', id: randomUUID(), payload: { workoutId: id, exerciseId: squat, sortOrder: 2 } },
    ]);
    const noSets = await call(user, 'update_workout', {
      id,
      revision: await revisionOf(user, id),
      exercises: [{ existing: 0 }, kept, { existing: 2, removeSets: [0] }],
    });
    expect(noSets.result.error).toMatch(/No set at index 0/);
    // The set left open isn't on the card, like in the volume.
    const { card } = await call(user, 'update_workout', { id, title: 'Brust' });
    expect(card.workout!.exercises[0]!.sets).toMatchObject([{ count: 2, kind: 'normal' }]);
  });

  it('refuses an undo as a whole after an edit of one set, or when a set was added to what it created', async () => {
    const user = await newUser();
    const id = await phoneWorkout(user);
    const { card } = await call(user, 'update_workout', {
      id,
      title: 'Brust',
      revision: await revisionOf(user, id),
      exercises: [{ existing: 0, sets: [{ existing: 1, weightKg: 90 }], removeSets: [0, 2] }, { existing: 1 }],
    });
    const changed = await workout(user, id);
    const { id: setId, version, ...set } = changed.exercises[0]!.sets[0]!;
    const workoutExerciseId = changed.exercises[0]!.id;
    await push(user, [
      { entity: 'workout_set', id: setId, baseVersion: version, payload: { ...set, workoutExerciseId, reps: 6 } },
    ]);
    expect((await undo(user, card)).body).toMatchObject({ code: 'coach_change_conflict' });
    // Nothing was restored: neither the title nor the sets.
    expect(await workout(user, id)).toMatchObject({
      title: 'Brust',
      exercises: [{ sets: [{ weightKg: 90, reps: 6 }] }, {}],
    });

    const logged = await call(user, 'log_workout', {
      title: 'Kniebeugen',
      date: yesterday,
      exercises: [{ exerciseId: squat, sets: [{ reps: 5, weightKg: 100 }] }],
    });
    const created = await workout(user, logged.card.workout!.workoutId);
    await push(user, [
      {
        entity: 'workout_set',
        payload: { workoutExerciseId: created.exercises[0]!.id, sortOrder: 1, kind: 'normal', reps: 5, weightKg: 105 },
      },
    ]);
    expect((await undo(user, logged.card)).body).toMatchObject({ code: 'coach_change_conflict' });
    expect((await workout(user, created.id)).exercises[0]!.sets).toHaveLength(2);
  });

  it('deletes a workout and brings it back with its sets, load and plan session, then undoes the older change', async () => {
    const user = await newUser();
    const res = await http(app)
      .post('/v1/plans')
      .set(as(user))
      .send({
        name: 'Kraft',
        focus: 'strength',
        startDate: yesterday,
        endDate: addDays(yesterday, 13),
        sessions: [{ date: yesterday, kind: 'strength', title: 'Kraft' }],
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const completion = async () =>
      (
        await admin.execute<{ status: string; workout: string | null }>(
          sql`select status, completed_workout_id as workout from app.planned_sessions where user_id = ${user.userId}`,
        )
      ).rows[0];

    const logged = await call(user, 'log_workout', {
      title: 'Kraft',
      date: yesterday,
      durationMin: 60,
      rpe: 8,
      exercises: [{ exerciseId: bench, sets: [{ count: 3, reps: 5, weightKg: 80 }] }],
    });
    const id = logged.card.workout!.workoutId;
    expect(await completion()).toEqual({ status: 'done', workout: id });
    const before = await workout(user, id);

    const removed = await call(user, 'delete_workout', { id });
    expect(removed.card).toMatchObject({ action: 'deleted', workout: { volumeKg: 1200 } });
    expect(await status(user, `/v1/workouts/${id}`)).toBe(404);
    expect(await completion()).toEqual({ status: 'planned', workout: null });
    expect((await undo(user, logged.card)).body).toMatchObject({ code: 'coach_change_conflict' });

    expect((await undo(user, removed.card)).status).toBe(200);
    expect(content(await workout(user, id))).toEqual(content(before));
    expect(await completion()).toEqual({ status: 'done', workout: id });
    expect(await records(user, bench)).toMatchObject({ max_weight: 80 });
    // A session the user unlinked stays open when a deletion is undone.
    await admin.execute(
      sql`update app.planned_sessions set status = 'planned', completed_workout_id = null, completion_source = null
          where user_id = ${user.userId}`,
    );
    const again = await call(user, 'delete_workout', { id });
    expect((await undo(user, again.card)).status).toBe(200);
    expect(await completion()).toEqual({ status: 'planned', workout: null });
    // With the session as the older change left it, that one can be undone next.
    expect((await undo(user, logged.card)).body).toMatchObject({ code: 'coach_change_conflict' });
    await admin.execute(
      sql`update app.planned_sessions set status = 'done', completed_workout_id = ${id}, completion_source = 'auto'
          where user_id = ${user.userId}`,
    );
    expect((await undo(user, logged.card)).status).toBe(200);
    expect(await status(user, `/v1/workouts/${id}`)).toBe(404);
    expect(await completion()).toEqual({ status: 'planned', workout: null });
  });

  it('never touches a running workout', async () => {
    const user = await newUser();
    const id = await phoneWorkout(user, { endedAt: null });
    for (const [tool, input] of [
      ['update_workout', { id, title: 'Neu' }],
      ['delete_workout', { id }],
      ['get_workout', { id, forUpdate: true }],
    ] as const) {
      const { cards, result } = await call(user, tool, input);
      expect(cards).toEqual([]);
      expect(result).toEqual({ error: 'No such finished workout' });
    }
    expect(await workout(user, id)).toMatchObject({ title: 'Drücken', endedAt: null });
  });

  it('creates, changes and deletes a routine, keeping its notes, with undo in reverse order', async () => {
    const user = await newUser();
    const routine = (id: string) => get<Routine>(user, `/v1/routines/${id}`);
    const created = await call(user, 'create_routine', {
      name: 'Oberkörper',
      exercises: [
        { exerciseId: bench, restS: 120, sets: [{ count: 3, reps: 6, repsMax: 8, weightKg: 80 }] },
        { exerciseId: squat, sets: [{ count: 2, reps: 5 }] },
      ],
    });
    expect(created.card).toMatchObject({
      kind: 'routine',
      action: 'created',
      routine: {
        name: 'Oberkörper',
        exercises: [
          { restS: 120, sets: [{ count: 3, reps: 6, repsMax: 8, weightKg: 80 }] },
          { restS: null, sets: [{ count: 2, reps: 5, repsMax: null, weightKg: null }] },
        ],
      },
    });
    const id = created.card.routine!.routineId;
    expect((await undo(user, created.card)).status).toBe(200);
    expect(await status(user, `/v1/routines/${id}`)).toBe(404);

    const res = await http(app)
      .post('/v1/routines')
      .set(as(user))
      .send({
        name: 'Push',
        notes: SECRET,
        exercises: [
          {
            exerciseId: bench,
            supersetGroup: 1,
            restS: 90,
            notes: SECRET,
            sets: [{ kind: 'normal', reps: 8, rpe: 8 }],
          },
          { exerciseId: squat, supersetGroup: 1, notes: SECRET, sets: [{ kind: 'normal', reps: 5 }] },
        ],
      });
    const before = res.body as Routine;
    const { revision } = (await call(user, 'get_routine', { id: before.id })).result;
    const changed = await call(user, 'update_routine', {
      id: before.id,
      revision,
      exercises: [{ existing: 1 }, { existing: 0, restS: 150, sets: [{ existing: 0, weightKg: 82.5 }, { reps: 6 }] }],
    });
    expect(changed.card).toMatchObject({ action: 'updated', routine: { exercises: [{}, { restS: 150 }] } });
    expect(await routine(before.id)).toMatchObject({
      notes: SECRET,
      exercises: [
        { exerciseId: squat, supersetGroup: 1, notes: SECRET },
        {
          exerciseId: bench,
          supersetGroup: 1,
          notes: SECRET,
          restS: 150,
          sets: [{ reps: 8, rpe: 8, weightKg: 82.5 }, { reps: 6 }],
        },
      ],
    });
    const unlisted = await call(user, 'update_routine', { id: before.id, name: 'Pull', removeExercises: [0] });
    expect(unlisted.result.error).toMatch(/Give the list of exercises that stay/);
    const removed = await call(user, 'delete_routine', { id: before.id });
    expect(removed.card).toMatchObject({ action: 'deleted', routine: { name: 'Push' } });
    expect(await status(user, `/v1/routines/${before.id}`)).toBe(404);
    expect((await undo(user, changed.card)).body).toMatchObject({ code: 'coach_change_conflict' });
    expect((await undo(user, removed.card)).status).toBe(200);
    expect((await undo(user, changed.card)).status).toBe(200);
    expect({ ...(await routine(before.id)), version: 0 }).toEqual({ ...before, version: 0 });
    expect(coach.seen.map((s) => s.prompt).join()).not.toContain(SECRET);
  });

  it('never reaches another account’s workouts, routines, custom exercises or changes', async () => {
    const owner = await newUser();
    const other = await newUser();
    const id = await phoneWorkout(owner);
    const routine = await call(owner, 'create_routine', {
      name: 'Meine',
      exercises: [{ exerciseId: bench, sets: [{ reps: 5 }] }],
    });
    const routineId = routine.card.routine!.routineId;
    const custom = await http(app)
      .post('/v1/exercises')
      .set(as(owner))
      .send({
        locale: 'de',
        name: 'Omas Zug',
        type: 'weight_reps',
        equipment: 'kettlebell',
        primaryMuscles: ['lats'],
        secondaryMuscles: [],
        mechanic: null,
        force: null,
      });
    const exercises = [{ exerciseId: bench, sets: [{ reps: 5 }] }];
    for (const [tool, input, error] of [
      ['update_workout', { id, title: 'Gekapert' }, 'No such finished workout'],
      ['delete_workout', { id }, 'No such finished workout'],
      ['update_routine', { id: routineId, name: 'Gekapert' }, 'No such routine'],
      ['delete_routine', { id: routineId }, 'No such routine'],
      ['log_workout', { title: 'X', date: yesterday, routineId, exercises }, 'No such routine'],
      [
        'create_routine',
        { name: 'X', exercises: [{ exerciseId: custom.body.id, sets: [{ reps: 5 }] }] },
        `No such exercise: ${custom.body.id}. Find it with find_exercises`,
      ],
    ] as const) {
      const { cards, result } = await call(other, tool, input);
      expect(cards).toEqual([]);
      expect(result, tool).toEqual({ error });
    }
    expect((await undo(other, routine.card)).body).toMatchObject({ code: 'not_found' });
    expect(await workout(owner, id)).toMatchObject({ title: 'Drücken' });
    expect(await get<Routine>(owner, `/v1/routines/${routineId}`)).toMatchObject({ name: 'Meine' });
  });
});
