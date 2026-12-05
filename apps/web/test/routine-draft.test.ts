import { describe, expect, it } from 'vitest';
import { fromRoutine, move, newExercise, toRoutineData } from '../src/strength/routine-draft';

const ids = ['a', 'b', 'c', 'd'].map((c) => `00000000-0000-4000-8000-00000000000${c}`);
const set = { kind: 'normal' as const, reps: 8, repsMax: 12, weightKg: 60, durationS: null, distanceM: null, rpe: 8 };
const routine = {
  name: 'Push',
  folderId: null,
  notes: null,
  sortOrder: 2,
  exercises: [
    { exerciseId: ids[0]!, supersetGroup: 4, restS: 60, notes: null, sets: [set] },
    { exerciseId: ids[1]!, supersetGroup: 4, restS: null, notes: 'slow', sets: [] },
    { exerciseId: ids[2]!, supersetGroup: null, restS: 90, notes: null, sets: [set, set] },
  ],
};

describe('routine draft', () => {
  it('round-trips a routine, renumbering superset groups and keeping hidden set fields', () => {
    const draft = fromRoutine(routine);
    expect(draft.exercises.map((e) => e.linkedToNext)).toEqual([true, false, false]);
    expect(toRoutineData(draft)).toEqual({
      ...routine,
      exercises: routine.exercises.map((e, i) => ({ ...e, supersetGroup: i < 2 ? 0 : null })),
    });
  });

  it('numbers separate chains and drops a link from the last exercise', () => {
    const draft = fromRoutine({ ...routine, exercises: [] });
    const exercises = ids.map((id, i) => ({ ...newExercise(id), linkedToNext: i !== 1 }));
    const data = toRoutineData({ ...draft, exercises });
    expect(data.exercises.map((e) => e.supersetGroup)).toEqual([0, 0, 1, 1]);
    expect(toRoutineData({ ...draft, exercises: exercises.slice(3) }).exercises[0]?.supersetGroup).toBeNull();
  });

  it('reads inputs as numbers and empty ones as null', () => {
    const exercise = newExercise(ids[0]!);
    const sets = [{ ...exercise.sets[0]!, reps: ' 5 ', repsMax: '', weightKg: '42,5' }];
    const data = toRoutineData({ ...fromRoutine(routine), exercises: [{ ...exercise, restS: '', sets }] });
    expect(data.exercises[0]).toMatchObject({ restS: null, sets: [{ reps: 5, repsMax: null, weightKg: 42.5 }] });
  });

  it('moves items within bounds only', () => {
    expect(move([1, 2, 3], 0, 2)).toEqual([2, 3, 1]);
    expect(move([1, 2, 3], 2, 0)).toEqual([3, 1, 2]);
    expect(move([1, 2, 3], 0, 3)).toEqual([1, 2, 3]);
  });
});
