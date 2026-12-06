import type { RoutineData, RoutineTargetSet, WorkoutSetKind } from '@enduva/contracts';

// The routine editor's working copy (task 2.4d): inputs as text, superset groups as stored (so a save keeps groups the
// editor didn't touch, adjacent or not), and stable keys for React and drag and drop. `toRoutineData` turns it back into the API's whole state.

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
  /** As stored: exercises with the same group form a superset, adjacent or not. */
  readonly supersetGroup: number | null;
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
  supersetGroup: null,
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
    exercises: exercises.map((exercise) => ({
      key: newKey(),
      exerciseId: exercise.exerciseId,
      restS: text(exercise.restS),
      notes: exercise.notes,
      supersetGroup: exercise.supersetGroup,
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
export const parseNumber = (value: string, integer: boolean) => {
  const parsed = Number(value.trim().replace(',', '.'));
  if (value.trim() === '' || !Number.isFinite(parsed)) return null;
  return integer ? Math.round(parsed) : parsed;
};

/** The routine as the API takes it. */
export function toRoutineData(draft: Draft): RoutineData {
  return {
    name: draft.name.trim(),
    folderId: draft.folderId,
    notes: draft.notes.trim() === '' ? null : draft.notes.trim(),
    sortOrder: draft.sortOrder,
    exercises: draft.exercises.map((exercise) => {
      return {
        exerciseId: exercise.exerciseId,
        supersetGroup: exercise.supersetGroup,
        restS: parseNumber(exercise.restS, true),
        notes: exercise.notes,
        sets: exercise.sets.map((set) => ({
          kind: set.kind,
          reps: parseNumber(set.reps, true),
          repsMax: parseNumber(set.repsMax, true),
          weightKg: parseNumber(set.weightKg, false),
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

const groupOf = (exercises: readonly DraftExercise[], index: number) => exercises[index]?.supersetGroup ?? null;

/** Whether another exercise shares this one's superset group. */
export const inSuperset = (exercises: readonly DraftExercise[], index: number) => {
  const group = groupOf(exercises, index);
  return group !== null && exercises.some((e, i) => i !== index && e.supersetGroup === group);
};

/** Whether the next exercise is in this one's superset group. */
export const linkedToNext = (exercises: readonly DraftExercise[], index: number) => {
  const group = groupOf(exercises, index);
  return group !== null && groupOf(exercises, index + 1) === group;
};

/**
 * Links the exercise at `index` with the next one (the next joins its group, a new one if it has none) or unlinks
 * them: the run of the group's exercises right after it moves to a new group (or none, if just one). Other groups and
 * members elsewhere in the routine keep their group; a group left with one member is dropped.
 */
export function linkWithNext(exercises: readonly DraftExercise[], index: number, on: boolean): DraftExercise[] {
  const next = [...exercises];
  const used = new Set(exercises.map((e) => e.supersetGroup));
  const fresh = () => {
    let group = 0;
    while (used.has(group)) group++;
    used.add(group);
    return group;
  };
  const current = next[index];
  if (current === undefined || next[index + 1] === undefined) return next;
  let group = current.supersetGroup;
  if (on) {
    if (group === null) next[index] = { ...current, supersetGroup: (group = fresh()) };
    next[index + 1] = { ...next[index + 1]!, supersetGroup: group };
  } else if (group !== null) {
    let end = index + 1;
    while (next[end]?.supersetGroup === group) end++;
    const moved = end - (index + 1) > 1 ? fresh() : null;
    for (let i = index + 1; i < end; i++) next[i] = { ...next[i]!, supersetGroup: moved };
  }
  // A group with a single member is no superset.
  return next.map((e, i) => (e.supersetGroup !== null && !inSuperset(next, i) ? { ...e, supersetGroup: null } : e));
}

export interface ProgressionItem {
  readonly exerciseId: string;
  readonly action: 'increase_weight' | 'add_reps' | 'hold' | 'no_history';
  readonly weightKg: number | null;
  readonly reps: number | null;
}

/** Whether the API gives the exercise a suggestion: one of its normal sets has a positive rep target (the first counts). */
const hasRepTarget = (exercise: DraftExercise) =>
  exercise.sets.some((set) => set.kind === 'normal' && set.reps.trim() !== '' && Number(set.reps) > 0);

/**
 * Matches the progression suggestions (task 2.11) to the draft's exercises, by their stable keys: each item, in routine
 * order, goes to the next exercise with its id that has a rep target (the API's filter, so an occurrence without one
 * doesn't take another's item). Match against the draft as it was when the suggestions were asked for, so a reorder
 * while they load doesn't move them to another occurrence.
 */
export function matchProgression(
  draft: Draft,
  items: readonly ProgressionItem[],
): ReadonlyMap<string, ProgressionItem> {
  const queue = [...items];
  const byKey = new Map<string, ProgressionItem>();
  for (const exercise of draft.exercises) {
    if (!hasRepTarget(exercise)) continue;
    const index = queue.findIndex((item) => item.exerciseId === exercise.exerciseId);
    if (index !== -1) byKey.set(exercise.key, queue.splice(index, 1)[0]!);
  }
  return byKey;
}

/**
 * The draft with the matched suggestions written into the normal sets of their exercises: reps always, the weight
 * only when one is suggested. A range stays unless the suggestion reaches or passes its top (rep-only progression goes
 * past it): then the target becomes a fixed one. Returns how many exercises changed.
 */
export function applyProgression(
  draft: Draft,
  byKey: ReadonlyMap<string, ProgressionItem>,
): { draft: Draft; changed: number } {
  let changed = 0;
  const exercises = draft.exercises.map((exercise) => {
    const item = byKey.get(exercise.key);
    if (item === undefined || item.action === 'no_history' || item.reps === null) return exercise;
    changed++;
    const { reps, weightKg } = item;
    return {
      ...exercise,
      sets: exercise.sets.map((set) =>
        set.kind === 'normal'
          ? {
              ...set,
              reps: String(reps),
              repsMax: set.repsMax.trim() !== '' && Number(set.repsMax) > reps ? set.repsMax : '',
              weightKg: weightKg === null ? set.weightKg : String(weightKg),
            }
          : set,
      ),
    };
  });
  return { draft: { ...draft, exercises }, changed };
}
