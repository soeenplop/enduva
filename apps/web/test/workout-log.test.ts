import type { RoutineData } from '@enduva/contracts';
import { describe, expect, it } from 'vitest';
import {
  addExercise,
  addSet,
  DEFAULT_REST_S,
  finishMutations,
  removeExercise,
  removeSet,
  restAfter,
  startWorkout,
  updateSet,
} from '../src/strength/workout-log';

const bench = '00000000-0000-4000-8000-000000000001';
const row = '00000000-0000-4000-8000-000000000002';
const routineId = '00000000-0000-4000-8000-0000000000aa';
const start = new Date('2026-12-01T10:00:00Z');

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

  it('turns the finished workout into sync creates, parents first, as the web', () => {
    let workout = startWorkout('Push A', start, 'Europe/Berlin', { id: routineId, data: routine });
    const exercise = workout.exercises[0]!;
    const done = '2026-12-01T10:05:00.000Z';
    workout = updateSet(workout, exercise.id, exercise.sets[1]!.id, { weightKg: '102,5', completedAt: done });
    const [batch, ...rest] = finishMutations(workout, new Date('2026-12-01T11:00:00Z'))!;
    expect(rest).toEqual([]);
    expect(batch!.map((m) => [m.entity, m.op, 'baseVersion' in m])).toEqual([
      ['workout', 'upsert', false],
      ['workout_exercise', 'upsert', false],
      ['workout_set', 'upsert', false],
      ['workout_set', 'upsert', false],
    ]);
    expect(batch![0]).toMatchObject({
      entityId: workout.id,
      mutationId: workout.mutationId,
      payload: { source: 'web', endedAt: '2026-12-01T11:00:00.000Z', recordingMode: 'none', routineId },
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
    // The same workout finished again sends the same mutation ids (a duplicate delivery on the server).
    expect(finishMutations(workout, new Date())![0]!.map((m) => m.mutationId)).toEqual(batch!.map((m) => m.mutationId));
  });

  it('refuses values the contract does not take and splits large workouts', () => {
    const workout = startWorkout('Push A', start, 'UTC', { id: routineId, data: routine });
    expect(finishMutations({ ...workout, title: '  ' }, start)).toBeNull();
    const exercise = workout.exercises[0]!;
    expect(
      finishMutations(updateSet(workout, exercise.id, exercise.sets[0]!.id, { weightKg: '2000' }), start),
    ).toBeNull();
    // A typo is not an empty field: Finish must fail instead of dropping the value.
    for (const change of [{ weightKg: '10O' }, { reps: '8x' }]) {
      expect(finishMutations(updateSet(workout, exercise.id, exercise.sets[0]!.id, change), start)).toBeNull();
    }
    const emptied = updateSet(workout, exercise.id, exercise.sets[0]!.id, { weightKg: ' ', reps: '' });
    expect(finishMutations(emptied, start)![0]![2]!.payload).toMatchObject({ weightKg: null, reps: null });

    let big = startWorkout('Big', start, 'UTC');
    for (let i = 0; i < 30; i++) big = addExercise(big, bench);
    for (const e of big.exercises) big = addSet(addSet(big, e.id), e.id);
    expect(finishMutations(big, start)!.map((b) => b.length)).toEqual([100, 21]);
  });
});
