import { type RoutineData, SYNC_PUSH_MAX, type SyncMutation, SyncPushRequest } from '@enduva/contracts';
import { describe, expect, it } from 'vitest';
import type { Outcome } from '../src/strength/outcome';
import {
  addExercise,
  addSet,
  DEFAULT_REST_S,
  prepareWorkoutFinish,
  removeExercise,
  removeSet,
  restAfter,
  startWorkout,
  updateSet,
  uploadWorkout,
} from '../src/strength/workout-log';

const bench = '00000000-0000-4000-8000-000000000001';
const row = '00000000-0000-4000-8000-000000000002';
const routineId = '00000000-0000-4000-8000-0000000000aa';
const start = new Date('2026-12-01T10:00:00Z');
const finish = new Date('2026-12-01T11:00:00Z');
type Upsert = Extract<SyncMutation, { op: 'upsert' }>;

const target = (kind: 'normal' | 'warmup', weightKg: number | null, reps: number | null) => ({
  kind,
  reps,
  repsMax: null,
  weightKg,
  durationS: null,
  distanceM: null,
  rpe: kind === 'normal' ? 8 : null,
});
const routine: RoutineData = {
  folderId: null,
  name: 'Push A',
  notes: null,
  sortOrder: 0,
  exercises: [
    {
      exerciseId: bench,
      supersetGroup: 0,
      restS: 120,
      notes: 'Pause',
      sets: [target('warmup', 40, 10), target('normal', 100, 5)],
    },
  ],
};

describe('workout log', () => {
  it('starts from a routine with its exercises and target sets, not done', () => {
    const workout = startWorkout('Push A', start, 'Europe/Berlin', { id: routineId, data: routine });
    expect(workout).toMatchObject({ routineId, title: 'Push A', startedAt: start.toISOString() });
    const [exercise] = workout.exercises;
    expect(exercise).toMatchObject({ exerciseId: bench, supersetGroup: 0, notes: 'Pause', restS: 120 });
    expect(exercise!.sets.map((s) => [s.kind, s.weightKg, s.reps, s.completedAt])).toEqual([
      ['warmup', '40', '10', null],
      ['normal', '100', '5', null],
    ]);
    expect(restAfter(exercise!)).toBe(120);
    const ids = [workout.id, workout.mutationId, exercise!.id, ...exercise!.sets.map((s) => s.id)];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('adds exercises with one empty set and copies the last set', () => {
    let workout = addExercise(startWorkout('Workout', start, 'UTC'), row);
    const exercise = workout.exercises[0]!;
    expect(exercise.sets).toHaveLength(1);
    expect(restAfter(exercise)).toBe(DEFAULT_REST_S);
    workout = updateSet(workout, exercise.id, exercise.sets[0]!.id, { weightKg: '60', reps: '8' });
    workout = addSet(workout, exercise.id);
    expect(workout.exercises[0]!.sets.map((s) => [s.kind, s.weightKg, s.reps])).toEqual([
      ['normal', '60', '8'],
      ['normal', '60', '8'],
    ]);
    workout = removeSet(workout, exercise.id, workout.exercises[0]!.sets[0]!.id);
    expect(workout.exercises[0]!.sets).toHaveLength(1);
    expect(removeExercise(workout, exercise.id).exercises).toEqual([]);
  });

  it('creates the workout and its children before the versioned completion update', () => {
    let workout = startWorkout('Push A', start, 'Europe/Berlin', { id: routineId, data: routine });
    const exercise = workout.exercises[0]!;
    const done = '2026-12-01T10:05:00.000Z';
    workout = updateSet(workout, exercise.id, exercise.sets[1]!.id, { weightKg: '102,5', completedAt: done });
    const {
      batches: [batch, completion],
      workout: saved,
    } = prepareWorkoutFinish(workout, finish)!;
    expect(batch!.map((m) => [m.entity, m.op, 'baseVersion' in m])).toEqual([
      ['workout', 'upsert', false],
      ['workout_exercise', 'upsert', false],
      ['workout_set', 'upsert', false],
      ['workout_set', 'upsert', false],
    ]);
    expect(batch![0]).toMatchObject({
      entityId: workout.id,
      mutationId: workout.mutationId,
      payload: { source: 'web', endedAt: null, recordingMode: 'none', routineId },
    });
    expect(batch![1]!.payload).toMatchObject({ workoutId: workout.id, exerciseId: bench, sortOrder: 0 });
    expect(batch![3]!.payload).toMatchObject({
      workoutExerciseId: exercise.id,
      sortOrder: 1,
      weightKg: 102.5,
      reps: 5,
      rpe: 8,
      completedAt: done,
    });
    expect(completion).toEqual([
      {
        ...batch![0],
        mutationId: saved.finish.mutationId,
        baseVersion: 1,
        payload: { ...batch![0]!.payload, endedAt: finish.toISOString() },
      },
    ]);
    expect(saved.finish.mutationId).not.toBe(workout.mutationId);
  });

  it('refuses values the contract does not take', () => {
    const workout = startWorkout('Push A', start, 'UTC', { id: routineId, data: routine });
    expect(prepareWorkoutFinish({ ...workout, title: '  ' }, start)).toBeNull();
    const exercise = workout.exercises[0]!;
    expect(
      prepareWorkoutFinish(updateSet(workout, exercise.id, exercise.sets[0]!.id, { weightKg: '2000' }), start),
    ).toBeNull();
    // A typo is not an empty field: Finish must fail instead of dropping the value.
    for (const change of [{ weightKg: '10O' }, { reps: '8x' }]) {
      expect(prepareWorkoutFinish(updateSet(workout, exercise.id, exercise.sets[0]!.id, change), start)).toBeNull();
    }
    const emptied = updateSet(workout, exercise.id, exercise.sets[0]!.id, { weightKg: ' ', reps: '' });
    expect(prepareWorkoutFinish(emptied, start)!.batches[0]![2]!.payload).toMatchObject({ weightKg: null, reps: null });
  });

  it('keeps a workout unfinished after a later batch fails and safely retries after lost responses', async () => {
    let big = startWorkout('Big', start, 'UTC');
    for (let i = 0; i < 30; i++) big = addExercise(big, bench);
    for (const e of big.exercises) big = addSet(addSet(big, e.id), e.id);
    const prepared = prepareWorkoutFinish(big, finish)!;
    expect(prepared.batches.map((b) => b.length)).toEqual([SYNC_PUSH_MAX, 21, 1]);

    const rows = new Map<string, { version: number; payload: Upsert['payload'] }>();
    const applied = new Set<string>();
    function sync(mutations: Upsert[]): Outcome<string[]> {
      expect(SyncPushRequest.safeParse({ mutations }).success).toBe(true);
      return {
        ok: true,
        data: mutations.map((mutation) => {
          if (applied.has(mutation.mutationId)) return 'applied';
          const current = rows.get(mutation.entityId);
          if (mutation.baseVersion !== current?.version) return 'conflict';
          if (mutation.entity === 'workout_exercise') expect(rows.has(String(mutation.payload.workoutId))).toBe(true);
          if (mutation.entity === 'workout_set')
            expect(rows.has(String(mutation.payload.workoutExerciseId))).toBe(true);
          rows.set(mutation.entityId, { version: (current?.version ?? 0) + 1, payload: mutation.payload });
          applied.add(mutation.mutationId);
          return 'applied';
        }),
      };
    }

    const unavailable = { ok: false, error: 'unavailable' } as const;
    let requests = 0;
    const failed = await uploadWorkout(prepared.batches, async (mutations) => {
      requests++;
      return requests === 2 ? unavailable : sync(mutations);
    });
    expect(failed).toEqual(unavailable);
    expect(requests).toBe(2);
    expect(rows.size).toBe(SYNC_PUSH_MAX);
    expect(rows.get(big.id)).toMatchObject({ version: 1, payload: { endedAt: null } });

    // Reloading after a failure must reuse both mutation IDs and the original finish time.
    const reloaded = JSON.parse(JSON.stringify(prepared.workout)) as typeof big;
    const retry = prepareWorkoutFinish(reloaded, new Date('2026-12-01T12:00:00Z'))!;
    expect(retry.batches).toEqual(prepared.batches);
    const lostCompletion = await uploadWorkout(retry.batches, async (mutations) => {
      const completing = mutations.some((mutation) => mutation.baseVersion !== undefined);
      if (completing) expect(rows.size).toBe(121);
      const result = sync(mutations);
      return completing ? unavailable : result;
    });
    expect(lostCompletion).toEqual(unavailable);
    expect(rows.get(big.id)).toMatchObject({ version: 2, payload: { endedAt: finish.toISOString() } });
    expect(await uploadWorkout(retry.batches, async (mutations) => sync(mutations))).toEqual({ ok: true, data: true });
    expect(rows.size).toBe(121);
    expect(rows.get(big.id)?.version).toBe(2);
  });

  it('does not send completion if a push accepted some mutations and rejected another', async () => {
    const workout = addExercise(startWorkout('Push A', start, 'UTC'), bench);
    const { batches } = prepareWorkoutFinish(workout, finish)!;
    const sent: Upsert[][] = [];
    const result = await uploadWorkout(batches, async (mutations) => {
      sent.push(mutations);
      return { ok: true, data: ['applied', 'applied', 'constraint_violation'] };
    });
    expect(result).toEqual({ ok: false, error: 'unavailable' });
    expect(sent).toEqual([batches[0]]);
    expect(sent[0]![0]!.payload.endedAt).toBeNull();
  });
});
