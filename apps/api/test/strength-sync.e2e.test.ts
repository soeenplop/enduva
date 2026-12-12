// Strength sync (task 2.2) against the LOCAL Supabase stack: routine folders, routines, workouts, workout exercises
// and sets through push and pull (ADR-0004), the health-data consent of workouts, deletes that take the children
// with them, two devices logging sets of one workout at the same time, and the REST views.
import { randomUUID } from 'node:crypto';

import {
  consentVersions,
  Exercise,
  ExerciseProgress,
  Routine,
  type RoutineData,
  RoutineFolder,
  RoutineFolderList,
  RoutineList,
  SyncPullResponse,
  type SyncMutationResult,
  SyncPushResponse,
  Workout,
  type WorkoutData,
  WorkoutIndex,
  WorkoutList,
  type WorkoutSetData,
} from '@enduva/contracts';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: strength sync e2e tests need `db:start` + `db:reset`');

const BENCH_PRESS = '00000000-0000-4000-8000-000000000001';

const routine = (overrides: Partial<RoutineData> = {}): RoutineData => ({
  folderId: null,
  name: 'Push A',
  notes: null,
  sortOrder: 0,
  exercises: [
    {
      exerciseId: BENCH_PRESS,
      supersetGroup: 1,
      restS: 90,
      notes: null,
      sets: [
        { kind: 'warmup', reps: 10, repsMax: null, weightKg: 40, durationS: null, distanceM: null, rpe: null },
        { kind: 'normal', reps: 6, repsMax: 8, weightKg: 80, durationS: null, distanceM: null, rpe: 8.5 },
      ],
    },
  ],
  ...overrides,
});
const workout = (overrides: Partial<WorkoutData> = {}): WorkoutData => ({
  routineId: null,
  title: 'Push A',
  startedAt: '2026-11-20T17:00:00.000Z',
  endedAt: null,
  timeZone: 'Europe/Berlin',
  notes: null,
  source: 'watch',
  recordingMode: 'mirrored',
  healthkitSaveOwner: 'watch',
  healthkitStatus: 'recording',
  healthkitWorkoutUuid: null,
  avgHeartRate: null,
  maxHeartRate: null,
  energyKcal: null,
  rpe: null,
  ...overrides,
});
const set = (workoutExerciseId: string, overrides: Partial<WorkoutSetData> = {}): WorkoutSetData => ({
  workoutExerciseId,
  sortOrder: 0,
  kind: 'normal',
  weightKg: 80,
  reps: 8,
  durationS: null,
  distanceM: null,
  rpe: 8,
  rir: 2,
  completedAt: null,
  ...overrides,
});

interface Mutation {
  readonly entity: string;
  readonly entityId?: string;
  readonly op?: 'upsert' | 'delete' | 'restore';
  readonly baseVersion?: number;
  readonly payload?: unknown;
}

describe.skipIf(auth === undefined)('strength sync (e2e, local Supabase)', () => {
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
  async function newUser(consent = true): Promise<Session> {
    const session = await createUser(auth!);
    created.push(session.userId);
    if (!consent) return session;
    const body = { granted: true, consentVersion: consentVersions.health_data, source: 'ios' };
    const res = await http(app).put('/v1/me/consents/health_data').set('authorization', bearer(session)).send(body);
    expect(res.status).toBe(200);
    return session;
  }
  async function push(user: Session, ...mutations: Mutation[]): Promise<SyncMutationResult[]> {
    const body = {
      mutations: mutations.map((m) => ({
        mutationId: randomUUID(),
        entityId: randomUUID(),
        op: 'upsert',
        ...m,
      })),
    };
    const res = await http(app).post('/v1/sync/push').set('authorization', bearer(user)).send(body);
    expect(res.status).toBe(200);
    return SyncPushResponse.parse(res.body).results;
  }
  async function pull(user: Session) {
    const res = await http(app).get('/v1/sync/pull').query({ limit: 1000 }).set('authorization', bearer(user));
    expect(res.status).toBe(200);
    return SyncPullResponse.parse(res.body).changes;
  }
  /** A workout with one exercise and one set, pushed in one batch: their ids. */
  async function loggedWorkout(user: Session) {
    const [w, e, s] = [randomUUID(), randomUUID(), randomUUID()];
    const results = await push(
      user,
      { entity: 'workout', entityId: w, payload: workout() },
      { entity: 'workout_exercise', entityId: e, payload: { workoutId: w, exerciseId: BENCH_PRESS, sortOrder: 0 } },
      { entity: 'workout_set', entityId: s, payload: set(e) },
    );
    expect(results.map((r) => r.status)).toEqual(['applied', 'applied', 'applied']);
    return { w, e, s };
  }

  it('syncs a folder, a routine with its exercises and a logged workout', async () => {
    const user = await newUser();
    const folder = randomUUID();
    const results = await push(
      user,
      { entity: 'routine_folder', entityId: folder, payload: { name: 'Upper body' } },
      { entity: 'routine', payload: routine({ folderId: folder }) },
    );
    expect(results.map((r) => r.status)).toEqual(['applied', 'applied']);
    const { w, e, s } = await loggedWorkout(user);

    const changes = await pull(user);
    expect(changes.map((c) => c.entity).sort()).toEqual(
      ['routine', 'routine_folder', 'workout', 'workout_exercise', 'workout_set'].sort(),
    );
    const data = (entity: string) => changes.find((c) => c.entity === entity)?.data;
    expect(data('routine_folder')).toEqual({ name: 'Upper body', sortOrder: 0 });
    expect(data('routine')).toEqual(routine({ folderId: folder }));
    expect(data('workout')).toMatchObject({ title: 'Push A', startedAt: expect.any(String), endedAt: null });
    expect(data('workout_exercise')).toEqual({
      workoutId: w,
      exerciseId: BENCH_PRESS,
      sortOrder: 0,
      supersetGroup: null,
      notes: null,
    });
    expect(data('workout_set')).toEqual(set(e));
    expect(changes.find((c) => c.entity === 'workout_set')?.id).toBe(s);
  });

  it('needs the health-data consent for workouts, not for routines', async () => {
    const user = await newUser(false);
    const results = await push(
      user,
      { entity: 'routine', payload: routine() },
      { entity: 'workout', payload: workout() },
    );
    expect(results.map((r) => [r.status, r.reason])).toEqual([
      ['applied', null],
      ['rejected', 'consent_required'],
    ]);
  });

  it('lets two devices log different sets of one workout, and conflicts on the same set', async () => {
    const user = await newUser();
    const { e, s } = await loggedWorkout(user);
    // The Watch adds a set while the iPhone completes the first one; both against what they last saw.
    const watch = await push(user, { entity: 'workout_set', payload: set(e, { sortOrder: 1, reps: 6 }) });
    const phone = await push(user, {
      entity: 'workout_set',
      entityId: s,
      baseVersion: 1,
      payload: set(e, { completedAt: '2026-11-20T17:05:00.000Z' }),
    });
    expect([watch[0]!.status, phone[0]!.status]).toEqual(['applied', 'applied']);
    // The Watch's late edit of the first set, made against version 1, loses to the iPhone's.
    const late = await push(user, { entity: 'workout_set', entityId: s, baseVersion: 1, payload: set(e, { reps: 9 }) });
    expect(late[0]).toMatchObject({ status: 'conflict', record: { version: 2, data: { reps: 8 } } });
  });

  it('tombstones a deleted workout’s exercises and sets', async () => {
    const user = await newUser();
    const { w, e, s } = await loggedWorkout(user);
    expect((await push(user, { entity: 'workout', entityId: w, op: 'delete', baseVersion: 1 }))[0]!.status).toBe(
      'applied',
    );
    const changes = await pull(user);
    expect(
      changes
        .filter((c) => c.deleted)
        .map((c) => c.id)
        .sort(),
    ).toEqual([w, e, s].sort());
    // The other device's own delete of the set finds the tombstone: a conflict it drops.
    const late = await push(user, { entity: 'workout_set', entityId: s, op: 'delete', baseVersion: 1 });
    expect(late[0]).toMatchObject({ status: 'conflict', record: { deleted: true } });
  });

  it('rejects a child without a parent of the user and invalid payloads', async () => {
    const [user, other] = [await newUser(), await newUser()];
    const { w } = await loggedWorkout(other);
    const results = await push(
      user,
      { entity: 'workout_exercise', payload: { workoutId: w, exerciseId: BENCH_PRESS } },
      { entity: 'workout_set', payload: set(randomUUID()) },
      { entity: 'workout', payload: workout({ endedAt: '2026-11-20T16:00:00.000Z' }) },
      { entity: 'workout_set', payload: { ...set(randomUUID()), rpe: 8.3 } },
      { entity: 'routine', payload: routine({ name: '   ' }) },
    );
    expect(results.map((r) => r.reason)).toEqual([
      'constraint_violation',
      'constraint_violation',
      'invalid_payload',
      'invalid_payload',
      'invalid_payload',
    ]);
  });

  // REST view (task 2.2): the web history and detail, and a delete devices pull.
  it('keeps an unfinished web upload out of workout history until completion', async () => {
    const user = await newUser();
    const id = randomUUID();
    const data = workout({ source: 'web', recordingMode: 'none', healthkitSaveOwner: 'none', healthkitStatus: null });
    const get = (path: string) => http(app).get(path).set('authorization', bearer(user));
    const [created] = await push(user, { entity: 'workout', entityId: id, payload: data });
    expect(created?.status).toBe('applied');
    expect(WorkoutList.parse((await get('/v1/workouts')).body).items).toEqual([]);
    expect((await get(`/v1/workouts/${id}`)).status).toBe(404);

    const endedAt = '2026-11-20T18:00:00.000Z';
    const [finished] = await push(user, {
      entity: 'workout',
      entityId: id,
      baseVersion: 1,
      payload: { ...data, endedAt },
    });
    expect(finished?.status).toBe('applied');
    expect(WorkoutList.parse((await get('/v1/workouts')).body).items.map((item) => item.id)).toEqual([id]);
    const detail = Workout.parse((await get(`/v1/workouts/${id}`)).body);
    expect(Date.parse(detail.endedAt!)).toBe(Date.parse(endedAt));
  });

  it('lists and shows workouts with their live exercises and sets, without another user’s, and deletes one', async () => {
    const [user, other] = [await newUser(), await newUser()];
    const { w, e, s } = await loggedWorkout(user);
    const removed = randomUUID();
    await push(
      user,
      { entity: 'workout_set', payload: set(e, { sortOrder: 1, kind: 'drop', weightKg: 60 }) },
      { entity: 'workout_set', entityId: removed, payload: set(e, { sortOrder: 2 }) },
      { entity: 'workout', payload: workout({ title: 'Older', startedAt: '2026-11-01T17:00:00.000Z' }) },
    );
    await push(user, { entity: 'workout_set', entityId: removed, op: 'delete', baseVersion: 1 });
    await loggedWorkout(other);
    const get = (path: string, who = user) => http(app).get(path).set('authorization', bearer(who));

    const list = WorkoutList.parse((await get('/v1/workouts?limit=1')).body);
    expect(list).toMatchObject({ items: [{ id: w, title: 'Push A', exerciseCount: 1, setCount: 2 }], nextOffset: 1 });
    const next = WorkoutList.parse((await get('/v1/workouts?offset=1')).body);
    expect(next.items.map((item) => item.title)).toEqual(['Older']);

    const detail = Workout.parse((await get(`/v1/workouts/${w}`)).body);
    expect(detail.exercises).toHaveLength(1);
    expect(detail.exercises[0]).toMatchObject({ id: e, exerciseId: BENCH_PRESS, version: 1 });
    expect(detail.exercises[0]!.sets.map((x) => [x.id === s, x.kind])).toEqual([
      [true, 'normal'],
      [false, 'drop'],
    ]);
    expect((await get(`/v1/workouts/${w}`, other)).status).toBe(404);
    expect((await http(app).delete(`/v1/workouts/${w}`).set('authorization', bearer(other))).status).toBe(404);

    expect((await http(app).delete(`/v1/workouts/${w}`).set('authorization', bearer(user))).status).toBe(204);
    expect((await get(`/v1/workouts/${w}`)).status).toBe(404);
    const tombstones = (await pull(user)).filter((c) => c.deleted).map((c) => c.id);
    expect(tombstones).toEqual(expect.arrayContaining([w, e, s]));
  });

  async function withdraw(user: Session) {
    const res = await http(app)
      .put('/v1/me/consents/health_data')
      .set('authorization', bearer(user))
      .send({ granted: false, source: 'ios' });
    expect(res.status).toBe(200);
  }

  it('reads workouts only with the consent, while the index and deleting work without it', async () => {
    const [user, other] = [await newUser(), await newUser()];
    const { w } = await loggedWorkout(user);
    const older = randomUUID();
    await push(user, {
      entity: 'workout',
      entityId: older,
      payload: workout({ title: 'Older', startedAt: '2026-11-01T17:00:00.000Z', endedAt: '2026-11-01T18:00:00.000Z' }),
    });
    await loggedWorkout(other);
    await withdraw(user);
    const get = (path: string) => http(app).get(path).set('authorization', bearer(user));

    for (const path of ['/v1/workouts', `/v1/workouts/${w}`]) {
      const res = await get(path);
      expect([path, res.status, res.body.code]).toEqual([path, 403, 'consent_required']);
    }
    expect((await get('/v1/workouts?limit=0')).status).toBe(400);

    const first = await get('/v1/workouts/index?limit=1');
    expect(first.status).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(WorkoutIndex.parse(first.body)).toEqual({
      items: [{ id: w, startedAt: '2026-11-20T17:00:00.000Z' }],
      nextOffset: 1,
    });
    // Nothing but the id and the start time.
    expect(Object.keys((first.body as { items: object[] }).items[0]!).sort()).toEqual(['id', 'startedAt']);
    const rest = WorkoutIndex.parse((await get('/v1/workouts/index?offset=1')).body);
    expect(rest).toEqual({ items: [{ id: older, startedAt: '2026-11-01T17:00:00.000Z' }], nextOffset: null });
    expect((await get('/v1/workouts/index?limit=0')).status).toBe(400);

    expect((await http(app).delete(`/v1/workouts/${w}`).set('authorization', bearer(user))).status).toBe(204);
    expect(WorkoutIndex.parse((await get('/v1/workouts/index')).body).items.map((i) => i.id)).toEqual([older]);
  });

  async function logCustomExercise(user: Session) {
    const created = await http(app)
      .post('/v1/exercises')
      .set('authorization', bearer(user))
      .send({
        locale: 'en',
        name: 'Custom Press',
        type: 'weight_reps',
        equipment: 'barbell',
        primaryMuscles: ['chest'],
      });
    expect(created.status).toBe(201);
    const { id: exerciseId } = Exercise.parse(created.body);
    const workoutId = randomUUID();
    const workoutExerciseId = randomUUID();
    const results = await push(
      user,
      { entity: 'workout', entityId: workoutId, payload: workout({ endedAt: '2026-11-20T18:00:00.000Z' }) },
      {
        entity: 'workout_exercise',
        entityId: workoutExerciseId,
        payload: { workoutId, exerciseId, sortOrder: 0 },
      },
      { entity: 'workout_set', payload: set(workoutExerciseId, { completedAt: '2026-11-20T17:10:00.000Z' }) },
    );
    expect(results.map((result) => result.status)).toEqual(['applied', 'applied', 'applied']);
    return { exerciseId, workoutId };
  }

  it('shows the caller’s progress after the exercise is deleted from the catalog', async () => {
    const user = await newUser();
    const { exerciseId, workoutId } = await logCustomExercise(user);
    const path = `/v1/exercises/${exerciseId}`;
    const getProgress = () => http(app).get(`${path}/progress`).set('authorization', bearer(user));

    const before = await getProgress();
    expect(before.status).toBe(200);
    const progress = ExerciseProgress.parse(before.body);
    expect(progress.sessions.map((session) => session.workoutId)).toEqual([workoutId]);
    expect(progress.records).toHaveLength(4);

    expect((await http(app).delete(path).set('authorization', bearer(user))).status).toBe(204);
    expect((await http(app).get(path).set('authorization', bearer(user))).status).toBe(404);

    const after = await getProgress();
    expect(after.status).toBe(200);
    expect(after.body).toEqual(progress);
  });

  it('returns empty progress for another user’s custom exercise with logged history', async () => {
    const [owner, caller] = [await newUser(), await newUser()];
    const { exerciseId, workoutId } = await logCustomExercise(owner);
    const getProgress = (user: Session) =>
      http(app).get(`/v1/exercises/${exerciseId}/progress`).set('authorization', bearer(user));

    const own = await getProgress(owner);
    expect(own.status).toBe(200);
    const progress = ExerciseProgress.parse(own.body);
    expect(progress.sessions.map((session) => session.workoutId)).toEqual([workoutId]);
    expect(progress.records).toHaveLength(4);

    const foreign = await getProgress(caller);
    expect(foreign.status).toBe(200);
    expect(foreign.body).toEqual({ exerciseId, sessions: [], records: [] });
  });

  it('gives an exercise’s progress over the completed working sets of finished workouts, only with consent and without another user’s', async () => {
    const [user, other] = [await newUser(), await newUser()];
    const done = (minute: number) => `2026-11-20T17:${String(minute).padStart(2, '0')}:00.000Z`;
    const [w1, e1, w2, e2, active, eActive] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    await push(
      user,
      {
        entity: 'workout',
        entityId: w2,
        payload: workout({ startedAt: '2026-11-27T17:00:00.000Z', endedAt: '2026-11-27T18:00:00.000Z' }),
      },
      { entity: 'workout_exercise', entityId: e2, payload: { workoutId: w2, exerciseId: BENCH_PRESS, sortOrder: 0 } },
      { entity: 'workout_set', payload: set(e2, { weightKg: 100, reps: 5, completedAt: done(30) }) },
      { entity: 'workout', entityId: w1, payload: workout({ endedAt: '2026-11-20T18:00:00.000Z' }) },
      { entity: 'workout_exercise', entityId: e1, payload: { workoutId: w1, exerciseId: BENCH_PRESS, sortOrder: 0 } },
      { entity: 'workout_set', payload: set(e1, { kind: 'warmup', weightKg: 40, reps: 10, completedAt: done(1) }) },
      { entity: 'workout_set', payload: set(e1, { sortOrder: 1, weightKg: 80, reps: 10, completedAt: done(5) }) },
      { entity: 'workout_set', payload: set(e1, { sortOrder: 2, weightKg: 120, reps: 1 }) },
      // Still in progress: its completed set would win every record but max reps if it counted.
      { entity: 'workout', entityId: active, payload: workout({ startedAt: '2026-11-28T17:00:00.000Z' }) },
      {
        entity: 'workout_exercise',
        entityId: eActive,
        payload: { workoutId: active, exerciseId: BENCH_PRESS, sortOrder: 0 },
      },
      {
        entity: 'workout_set',
        payload: set(eActive, { weightKg: 150, reps: 8, completedAt: '2026-11-28T17:10:00.000Z' }),
      },
    );
    await loggedWorkout(other);
    const get = (who: Session) =>
      http(app).get(`/v1/exercises/${BENCH_PRESS}/progress`).set('authorization', bearer(who));

    const res = await get(user);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const progress = ExerciseProgress.parse(res.body);
    expect(progress.sessions).toEqual([
      {
        workoutId: w1,
        startedAt: '2026-11-20T17:00:00.000Z',
        estOneRepMaxKg: 80 * (1 + 10 / 30),
        maxWeightKg: 80,
        volumeKg: 800,
        maxReps: 10,
      },
      {
        workoutId: w2,
        startedAt: '2026-11-27T17:00:00.000Z',
        estOneRepMaxKg: 100 * (1 + 5 / 30),
        maxWeightKg: 100,
        volumeKg: 500,
        maxReps: 5,
      },
    ]);
    expect(progress.records.map((r) => [r.kind, r.workoutId])).toEqual([
      ['max_weight', w2],
      ['est_1rm', w2],
      ['max_volume_set', w1],
      ['max_reps', w1],
    ]);
    const others = ExerciseProgress.parse((await get(other)).body);
    expect(others.sessions).toHaveLength(0);
    const unknown = await http(app).get(`/v1/exercises/${randomUUID()}/progress`).set('authorization', bearer(user));
    expect(unknown.body).toMatchObject({ sessions: [], records: [] });
    expect((await http(app).get('/v1/exercises/nope/progress').set('authorization', bearer(user))).status).toBe(400);

    await withdraw(user);
    const refused = await get(user);
    expect([refused.status, refused.body.code]).toEqual([403, 'consent_required']);
  });

  it('creates, reads, replaces and deletes folders and routines over REST, seen by the sync pull', async () => {
    const [user, other] = [await newUser(false), await newUser(false)];
    const as = (who: Session) => ({ authorization: bearer(who) });
    const created = await http(app).post('/v1/routine-folders').set(as(user)).send({ name: 'Legs' });
    expect(created.status).toBe(201);
    const folder = RoutineFolder.parse(created.body);
    expect(created.headers['etag']).toBe('"1"');

    const made = await http(app)
      .post('/v1/routines')
      .set(as(user))
      .send(routine({ folderId: folder.id }));
    const first = Routine.parse(made.body);
    expect(first).toEqual({ id: first.id, version: 1, ...routine({ folderId: folder.id }) });
    expect((await http(app).post('/v1/routines').set(as(user)).send({ name: 'No exercises' })).status).toBe(400);

    const path = `/v1/routines/${first.id}`;
    const edit = routine({ name: 'Legs A', exercises: [] });
    expect((await http(app).put(path).set(as(user)).send(edit)).status).toBe(428);
    expect((await http(app).put(path).set(as(user)).set('if-match', '"2"').send(edit)).status).toBe(412);
    expect((await http(app).put(path).set(as(other)).set('if-match', '"1"').send(edit)).status).toBe(404);
    const replaced = await http(app).put(path).set(as(user)).set('if-match', '"1"').send(edit);
    expect(replaced.status).toBe(200);
    expect(Routine.parse(replaced.body)).toMatchObject({ version: 2, name: 'Legs A', folderId: null, exercises: [] });

    const lists = await Promise.all(
      ['/v1/routines', '/v1/routine-folders'].map(async (p) => (await http(app).get(p).set(as(user))).body),
    );
    expect(RoutineList.parse(lists[0]).items.map((r) => r.id)).toEqual([first.id]);
    expect(RoutineFolderList.parse(lists[1]).items.map((f) => f.name)).toEqual(['Legs']);
    expect(RoutineList.parse((await http(app).get('/v1/routines').set(as(other))).body).items).toEqual([]);

    expect((await http(app).delete(path).set(as(user)).set('if-match', '"2"')).status).toBe(204);
    expect((await http(app).get(path).set(as(user))).status).toBe(404);
    const changes = await pull(user);
    expect(changes.find((c) => c.id === first.id)).toMatchObject({ deleted: true, version: 3 });
    expect(changes.find((c) => c.id === folder.id)).toMatchObject({ deleted: false, data: { name: 'Legs' } });
  });
});
