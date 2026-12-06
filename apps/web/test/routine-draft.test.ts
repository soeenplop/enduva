import { describe, expect, it } from 'vitest';
import {
  applyProgression,
  type Draft,
  fromRoutine,
  inSuperset,
  linkedToNext,
  linkWithNext,
  matchProgression,
  move,
  newExercise,
  toRoutineData,
} from '../src/strength/routine-draft';

const ids = ['a', 'b', 'c', 'd'].map((c) => `00000000-0000-4000-8000-00000000000${c}`);
const set = { kind: 'normal' as const, reps: 8, repsMax: 12, weightKg: 60, durationS: null, distanceM: null, rpe: 8 };
const exercise = (i: number, supersetGroup: number | null) => ({
  exerciseId: ids[i]!,
  supersetGroup,
  restS: 60,
  notes: null,
  sets: [set],
});
const routine = {
  name: 'Push',
  folderId: null,
  notes: null,
  sortOrder: 2,
  exercises: [{ ...exercise(0, 4), notes: 'slow' }, { ...exercise(1, 4), restS: null, sets: [] }, exercise(2, null)],
};
const groups = (exercises: readonly { supersetGroup: number | null }[]) => exercises.map((e) => e.supersetGroup);

describe('routine draft', () => {
  it('round-trips a routine with its superset groups and hidden set fields', () => {
    const draft = fromRoutine(routine);
    expect(draft.exercises.map((_, i) => linkedToNext(draft.exercises, i))).toEqual([true, false, false]);
    expect(toRoutineData(draft)).toEqual(routine);
  });

  it('keeps a nonadjacent group through a rename and a reorder', () => {
    const spread = { ...routine, exercises: [exercise(0, 7), exercise(1, null), exercise(2, 7)] };
    const draft = { ...fromRoutine(spread), name: 'Push B' };
    expect(toRoutineData(draft)).toEqual({ ...spread, name: 'Push B' });
    expect(draft.exercises.map((_, i) => inSuperset(draft.exercises, i))).toEqual([true, false, true]);
    expect(groups(toRoutineData({ ...draft, exercises: move(draft.exercises, 2, 1) }).exercises)).toEqual([7, 7, null]);
  });

  it('links and unlinks the next exercise without touching other groups', () => {
    const draft = fromRoutine({
      ...routine,
      exercises: [exercise(0, null), exercise(1, null), exercise(2, 0), exercise(3, 0)],
    });
    // A new group for the first two: 1, as 0 is taken.
    const linked = linkWithNext(draft.exercises, 0, true);
    expect(groups(linked)).toEqual([1, 1, 0, 0]);
    // Joining the next one into a group pulls it out of its old one, which keeps its other member only: dropped.
    expect(groups(linkWithNext(linked, 1, true))).toEqual([1, 1, 1, null]);
    // Unlinking leaves both alone again.
    expect(groups(linkWithNext(linked, 0, false))).toEqual([null, null, 0, 0]);
    // Unlinking in the middle of a run of three splits off the tail as its own group.
    const three = linkWithNext(linkWithNext(draft.exercises, 0, true), 1, true);
    expect(groups(three)).toEqual([1, 1, 1, null]);
    expect(groups(linkWithNext(three, 0, false))).toEqual([null, 0, 0, null]);
    // The last exercise has no next one.
    expect(groups(linkWithNext(draft.exercises, 3, true))).toEqual([null, null, 0, 0]);
  });

  it('reads inputs as numbers and empty ones as null', () => {
    const added = newExercise(ids[0]!);
    const sets = [{ ...added.sets[0]!, reps: ' 5 ', repsMax: '', weightKg: '42,5' }];
    const data = toRoutineData({ ...fromRoutine(routine), exercises: [{ ...added, restS: '', sets }] });
    expect(data.exercises[0]).toMatchObject({
      supersetGroup: null,
      restS: null,
      sets: [{ reps: 5, repsMax: null, weightKg: 42.5 }],
    });
  });

  it('moves items within bounds only', () => {
    expect(move([1, 2, 3], 0, 2)).toEqual([2, 3, 1]);
    expect(move([1, 2, 3], 2, 0)).toEqual([3, 1, 2]);
    expect(move([1, 2, 3], 0, 3)).toEqual([1, 2, 3]);
  });

  it('writes progression suggestions into the normal sets of the matching exercises', () => {
    const draft = fromRoutine({
      ...routine,
      exercises: [
        { ...exercise(0, null), sets: [{ ...set, kind: 'warmup' }, set, set] },
        exercise(1, null),
        exercise(0, null),
        exercise(2, null),
      ],
    });
    const { draft: next, changed } = applyProgressionTo(draft, [
      { exerciseId: ids[0]!, action: 'increase_weight', weightKg: 62.5, reps: 8 },
      { exerciseId: ids[1]!, action: 'no_history', weightKg: null, reps: null },
      { exerciseId: ids[0]!, action: 'add_reps', weightKg: null, reps: 11 },
    ]);
    expect(changed).toBe(2);
    const sets = next.exercises.map((e) => e.sets.map((s) => [s.kind, s.reps, s.repsMax, s.weightKg]));
    expect(sets).toEqual([
      [
        ['warmup', '8', '12', '60'],
        ['normal', '8', '12', '62.5'],
        ['normal', '8', '12', '62.5'],
      ],
      [['normal', '8', '12', '60']],
      [['normal', '11', '12', '60']],
      [['normal', '8', '12', '60']],
    ]);
  });

  it('clears a range the suggestion reaches and skips occurrences without a rep target', () => {
    const draft = fromRoutine({
      ...routine,
      exercises: [
        { ...exercise(0, null), sets: [{ ...set, kind: 'warmup' }] },
        // A 0-rep normal set before the target: the API takes the later one, so this occurrence still counts.
        {
          ...exercise(0, null),
          sets: [
            { ...set, reps: 0 },
            { ...set, reps: 8, repsMax: 12, weightKg: null },
          ],
        },
        { ...exercise(1, null), sets: [{ ...set, reps: 8, repsMax: 12 }] },
      ],
    });
    const { draft: next, changed } = applyProgressionTo(draft, [
      { exerciseId: ids[0]!, action: 'add_reps', weightKg: null, reps: 13 },
      { exerciseId: ids[1]!, action: 'add_reps', weightKg: 60, reps: 11 },
    ]);
    expect(changed).toBe(2);
    expect(next.exercises.map((e) => e.sets.map((s) => [s.kind, s.reps, s.repsMax]))).toEqual([
      [['warmup', '8', '12']],
      [
        ['normal', '13', ''],
        ['normal', '13', ''],
      ],
      [['normal', '11', '12']],
    ]);
  });

  it('keeps suggestions with their occurrence when the exercises move while they load', () => {
    const draft = fromRoutine({
      ...routine,
      exercises: [
        { ...exercise(0, null), sets: [{ ...set, reps: 5, repsMax: null }] },
        { ...exercise(0, null), sets: [{ ...set, reps: 10, repsMax: 12 }] },
      ],
    });
    const byKey = matchProgression(draft, [
      { exerciseId: ids[0]!, action: 'increase_weight', weightKg: 62.5, reps: 5 },
      { exerciseId: ids[0]!, action: 'add_reps', weightKg: 60, reps: 11 },
    ]);
    const moved = { ...draft, exercises: move(draft.exercises, 1, 0) };
    const { draft: next } = applyProgression(moved, byKey);
    expect(next.exercises.map((e) => e.sets.map((s) => [s.reps, s.repsMax, s.weightKg]))).toEqual([
      [['11', '12', '60']],
      [['5', '', '62.5']],
    ]);
  });
});

function applyProgressionTo(draft: Draft, items: Parameters<typeof matchProgression>[1]) {
  return applyProgression(draft, matchProgression(draft, items));
}
