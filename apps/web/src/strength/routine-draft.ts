import type { RoutineData, RoutineTargetSet, WorkoutSetKind } from '@enduva/contracts';

// The routine editor's working copy (task 2.4c): inputs as text, a superset as a chain of exercises each linked to the
// next, and stable keys for React and drag and drop. `toRoutineData` turns it back into the API's whole state.

export interface DraftSet {
  readonly key: string;
  readonly kind: WorkoutSetKind;
  readonly reps: string;
  readonly repsMax: string;
  readonly weightKg: string;
  /** Target fields the editor doesn't show; kept as they were. */
  readonly rest: Pick<RoutineTargetSet, 'durationS' | 'distanceM' | 'rpe'>;
}

export interface DraftExercise {
  readonly key: string;
  readonly exerciseId: string;
  readonly restS: string;
  readonly notes: string | null;
  /** Forms a superset with the next exercise. */
  readonly linkedToNext: boolean;
  readonly sets: readonly DraftSet[];
}

export interface Draft {
  readonly name: string;
  readonly folderId: string | null;
  readonly notes: string;
  readonly sortOrder: number;
  readonly exercises: readonly DraftExercise[];
}

let counter = 0;
export const newKey = () => `k${++counter}`;

const text = (value: number | null) => (value === null ? '' : String(value));

export const newSet = (from?: DraftSet): DraftSet => ({
  key: newKey(),
  kind: from?.kind ?? 'normal',
  reps: from?.reps ?? '10',
  repsMax: from?.repsMax ?? '',
  weightKg: from?.weightKg ?? '',
  rest: from?.rest ?? { durationS: null, distanceM: null, rpe: null },
});

export const newExercise = (exerciseId: string): DraftExercise => ({
  key: newKey(),
  exerciseId,
  restS: '90',
  notes: null,
  linkedToNext: false,
  sets: [newSet(), newSet(), newSet()],
});

export const emptyDraft = (folderId: string | null): Draft => ({
  name: '',
  folderId,
  notes: '',
  sortOrder: 0,
  exercises: [],
});

export function fromRoutine(routine: RoutineData): Draft {
  const { exercises } = routine;
  return {
    name: routine.name,
    folderId: routine.folderId,
    notes: routine.notes ?? '',
    sortOrder: routine.sortOrder,
    exercises: exercises.map((exercise, index) => ({
      key: newKey(),
      exerciseId: exercise.exerciseId,
      restS: text(exercise.restS),
      notes: exercise.notes,
      linkedToNext: exercise.supersetGroup !== null && exercises[index + 1]?.supersetGroup === exercise.supersetGroup,
      sets: exercise.sets.map((set) => ({
        key: newKey(),
        kind: set.kind,
        reps: text(set.reps),
        repsMax: text(set.repsMax),
        weightKg: text(set.weightKg),
        rest: { durationS: set.durationS, distanceM: set.distanceM, rpe: set.rpe },
      })),
    })),
  };
}

/** A number from an input, or null when empty or not a number. */
const number = (value: string, integer: boolean) => {
  const parsed = Number(value.trim().replace(',', '.'));
  if (value.trim() === '' || !Number.isFinite(parsed)) return null;
  return integer ? Math.round(parsed) : parsed;
};

/** The routine as the API takes it. Each chain of linked exercises gets one superset group, numbered from 0. */
export function toRoutineData(draft: Draft): RoutineData {
  let group = -1;
  let inChain = false;
  return {
    name: draft.name.trim(),
    folderId: draft.folderId,
    notes: draft.notes.trim() === '' ? null : draft.notes.trim(),
    sortOrder: draft.sortOrder,
    exercises: draft.exercises.map((exercise, index) => {
      // The last exercise has no next one to link to.
      const linksNext = exercise.linkedToNext && index < draft.exercises.length - 1;
      const linked = linksNext || inChain;
      if (linked && !inChain) group++;
      inChain = linksNext;
      return {
        exerciseId: exercise.exerciseId,
        supersetGroup: linked ? group : null,
        restS: number(exercise.restS, true),
        notes: exercise.notes,
        sets: exercise.sets.map((set) => ({
          kind: set.kind,
          reps: number(set.reps, true),
          repsMax: number(set.repsMax, true),
          weightKg: number(set.weightKg, false),
          ...set.rest,
        })),
      };
    }),
  };
}

/** `list` with the item at `from` moved to `to`. */
export function move<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  if (from < 0 || from >= list.length || to < 0 || to >= list.length) return next;
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item as T);
  return next;
}
