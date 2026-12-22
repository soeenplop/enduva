// Progression suggestions (task 2.11) against the LOCAL Supabase stack: double progression from the last finished
// workout of each routine exercise, scoped to the routine's owner.
import { randomUUID } from 'node:crypto';

import { consentVersions, Routine, RoutineProgression } from '@enduva/contracts';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  API_URL,
  libraryExerciseId,
  localAuth,
  newUser as createUser,
  removeTestUser,
  type Session,
} from './local-supabase.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: routine progression e2e tests need `db:start` + `db:reset`');

/** Barbell bench press (medium grip) of the exercise library. */
let BENCH_PRESS = '';

describe.skipIf(auth === undefined)('routine progression (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  const users: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    BENCH_PRESS = await libraryExerciseId('barbell-bench-press-medium-grip');
    app = await createTestApp(
      testEnv({
        DATABASE_URL: API_URL,
        AUTH_ISSUER: auth.issuer,
      }),
    );
  });

  afterAll(async () => {
    await app?.close();
    await Promise.allSettled(users.map((userId) => removeTestUser(auth!, userId)));
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  async function newUser(consent = true): Promise<Session> {
    const session = await createUser(auth!);
    users.push(session.userId);
    if (!consent) return session;
    const body = { granted: true, consentVersion: consentVersions.health_data, source: 'web' };
    const res = await http(app).put('/v1/me/consents/health_data').set('authorization', bearer(session)).send(body);
    expect(res.status).toBe(200);
    return session;
  }

  it('suggests double progression from the last finished workout', async () => {
    const user = await newUser();
    const sets = (reps: number, repsMax: number | null) =>
      [1, 2].map(() => ({ kind: 'normal', reps, repsMax, weightKg: 80, durationS: null, distanceM: null, rpe: null }));
    const routineRes = await http(app)
      .post('/v1/routines')
      .set('authorization', bearer(user))
      .send({
        name: 'Push',
        exercises: [
          { exerciseId: BENCH_PRESS, sets: sets(6, 8) },
          { exerciseId: randomUUID(), sets: sets(10, null) },
        ],
      });
    expect(routineRes.status).toBe(201);
    const routine = Routine.parse(routineRes.body);
    const [w, e, open, openE] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const workout = (endedAt: string | null) => ({
      routineId: routine.id,
      title: 'Push',
      startedAt: endedAt === null ? '2026-11-22T17:00:00.000Z' : '2026-11-20T17:00:00.000Z',
      endedAt,
      timeZone: 'Europe/Berlin',
      source: 'web',
      recordingMode: 'none',
      healthkitSaveOwner: 'none',
    });
    const set = (workoutExerciseId: string, sortOrder: number, weightKg: number, reps: number) => ({
      entity: 'workout_set',
      entityId: randomUUID(),
      payload: {
        workoutExerciseId,
        sortOrder,
        kind: 'normal',
        weightKg,
        reps,
        completedAt: '2026-11-20T17:10:00.000Z',
      },
    });
    const mutations = [
      { entity: 'workout', entityId: w, payload: workout('2026-11-20T18:00:00.000Z') },
      { entity: 'workout_exercise', entityId: e, payload: { workoutId: w, exerciseId: BENCH_PRESS } },
      set(e, 0, 80, 8),
      set(e, 1, 80, 8),
      // A workout still in progress doesn't count yet.
      { entity: 'workout', entityId: open, payload: workout(null) },
      { entity: 'workout_exercise', entityId: openE, payload: { workoutId: open, exerciseId: BENCH_PRESS } },
      set(openE, 0, 100, 3),
    ].map((m) => ({ mutationId: randomUUID(), op: 'upsert', ...m }));
    const pushed = await http(app).post('/v1/sync/push').set('authorization', bearer(user)).send({ mutations });
    expect(pushed.status).toBe(200);
    expect(pushed.body.results.map((r: { status: string }) => r.status)).not.toContain('rejected');
    const res = await http(app).get(`/v1/routines/${routine.id}/progression`).set('authorization', bearer(user));
    expect(res.status).toBe(200);
    expect(RoutineProgression.parse(res.body).items).toEqual([
      { exerciseId: BENCH_PRESS, action: 'increase_weight', weightKg: 82.5, reps: 6 },
      { exerciseId: routine.exercises[1]!.exerciseId, action: 'no_history', weightKg: null, reps: null },
    ]);
    const other = await newUser();
    const hidden = await http(app).get(`/v1/routines/${routine.id}/progression`).set('authorization', bearer(other));
    expect(hidden.status).toBe(404);

    // Derived from the workouts, so health data: not without the consent.
    const withdrawn = await http(app)
      .put('/v1/me/consents/health_data')
      .set('authorization', bearer(user))
      .send({ granted: false, source: 'web' });
    expect(withdrawn.status).toBe(200);
    const refused = await http(app).get(`/v1/routines/${routine.id}/progression`).set('authorization', bearer(user));
    expect([refused.status, refused.body.code]).toEqual([403, 'consent_required']);
  });

  it('lowers assistance, skips warm-up-only workouts and stays within the routine bounds', async () => {
    const user = await newUser();
    const created = await http(app)
      .post('/v1/exercises')
      .set('authorization', bearer(user))
      .send({
        locale: 'en',
        name: 'Machine assisted pull-up',
        type: 'assisted_bodyweight',
        equipment: 'machine',
        primaryMuscles: ['lats'],
      });
    expect(created.status).toBe(201);
    const assisted = created.body.id as string;
    const target = (reps: number, repsMax: number | null, weightKg: number | null) => [
      { kind: 'normal', reps, repsMax, weightKg, durationS: null, distanceM: null, rpe: null },
    ];
    const routineRes = await http(app)
      .post('/v1/routines')
      .set('authorization', bearer(user))
      .send({
        name: 'Pull',
        exercises: [
          { exerciseId: assisted, sets: target(6, 8, 30) },
          { exerciseId: BENCH_PRESS, sets: target(1, null, 1000) },
        ],
      });
    expect(routineRes.status).toBe(201);
    const routine = Routine.parse(routineRes.body);
    const mutations: object[] = [];
    function workout(startedAt: string, exerciseId: string, sets: [kind: string, weightKg: number, reps: number][]) {
      const [w, e] = [randomUUID(), randomUUID()];
      const payload = {
        routineId: routine.id,
        title: 'Pull',
        startedAt,
        endedAt: startedAt.replace('T17', 'T18'),
        timeZone: 'Europe/Berlin',
        source: 'web',
        recordingMode: 'none',
        healthkitSaveOwner: 'none',
      };
      mutations.push(
        { entity: 'workout', entityId: w, payload },
        { entity: 'workout_exercise', entityId: e, payload: { workoutId: w, exerciseId } },
        ...sets.map(([kind, weightKg, reps], sortOrder) => ({
          entity: 'workout_set',
          entityId: randomUUID(),
          payload: { workoutExerciseId: e, sortOrder, kind, weightKg, reps, completedAt: startedAt },
        })),
      );
    }
    // Mixed assistance: the least-assisted (hardest) sets are the baseline.
    workout('2026-11-20T17:00:00.000Z', assisted, [
      ['normal', 30, 8],
      ['normal', 20, 8],
    ]);
    // A later warm-up-only workout doesn't replace the last working session.
    workout('2026-11-21T17:00:00.000Z', assisted, [['warmup', 40, 5]]);
    workout('2026-11-20T17:00:00.000Z', BENCH_PRESS, [['normal', 1000, 1]]);
    const pushed = await http(app)
      .post('/v1/sync/push')
      .set('authorization', bearer(user))
      .send({ mutations: mutations.map((m) => ({ mutationId: randomUUID(), op: 'upsert', ...m })) });
    expect(pushed.status).toBe(200);
    expect(pushed.body.results.map((r: { status: string }) => r.status)).not.toContain('rejected');
    const res = await http(app).get(`/v1/routines/${routine.id}/progression`).set('authorization', bearer(user));
    expect(res.status).toBe(200);
    expect(RoutineProgression.parse(res.body).items).toEqual([
      { exerciseId: assisted, action: 'increase_weight', weightKg: 17.5, reps: 6 },
      { exerciseId: BENCH_PRESS, action: 'increase_weight', weightKg: 1000, reps: 1 },
    ]);
  });
});
