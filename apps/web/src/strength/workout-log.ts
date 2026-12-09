import {
  type RoutineData,
  SYNC_PUSH_MAX,
  type SyncMutation,
  WorkoutData,
  WorkoutExerciseData,
  WorkoutSetData,
  type WorkoutSetKind,
} from '@enduva/contracts';
import type { Outcome } from './outcome';
import { parseNumber } from './routine-draft';

// The web workout lives in the browser (localStorage, per account) until Finish starts uploading it.
// Entity and mutation ids are stable across retries (ADR-0004).

/** The rest after a set when the routine names none (as on the iPhone). */
export const DEFAULT_REST_S = 90;

export interface LogSet {
  readonly id: string;
  readonly mutationId: string;
  readonly kind: WorkoutSetKind;
  readonly weightKg: string;
  readonly reps: string;
  readonly completedAt: string | null;
  /** Target fields the logger doesn't show; sent as they came from the routine. */
  readonly rest: Pick<WorkoutSetData, 'durationS' | 'distanceM' | 'rpe'>;
}

export interface LogExercise {
  readonly id: string;
  readonly mutationId: string;
  readonly exerciseId: string;
  readonly supersetGroup: number | null;
  readonly notes: string | null;
  /** The routine's rest after each set; null: the default. */
  readonly restS: number | null;
  readonly sets: readonly LogSet[];
}

export interface LogWorkout {
  readonly id: string;
  readonly mutationId: string;
  readonly routineId: string | null;
  readonly title: string;
  readonly startedAt: string;
  readonly timeZone: string;
  readonly exercises: readonly LogExercise[];
  /** Frozen before the first push so reloads retry the same snapshot and completion mutation. */
  readonly finish?: { readonly mutationId: string; readonly endedAt: string };
}

const uuid = () => crypto.randomUUID();
const ids = () => ({ id: uuid(), mutationId: uuid() });
const text = (value: number | null) => (value === null ? '' : String(value));
const noTarget = { durationS: null, distanceM: null, rpe: null };

/** Starts a workout now, empty or with a routine's exercises and target sets (not yet done). */
export function startWorkout(
  title: string,
  now: Date,
  timeZone: string,
  routine?: { readonly id: string; readonly data: RoutineData },
): LogWorkout {
  return {
    ...ids(),
    routineId: routine?.id ?? null,
    title,
    startedAt: now.toISOString(),
    timeZone,
    exercises: (routine?.data.exercises ?? []).map((planned) => ({
      ...ids(),
      exerciseId: planned.exerciseId,
      supersetGroup: planned.supersetGroup,
      notes: planned.notes,
      restS: planned.restS,
      sets: planned.sets.map((target) => ({
        ...ids(),
        kind: target.kind,
        weightKg: text(target.weightKg),
        reps: text(target.reps),
        completedAt: null,
        rest: { durationS: target.durationS, distanceM: target.distanceM, rpe: target.rpe },
      })),
    })),
  };
}

/** A new set after `last`: its kind (warm-up stays warm-up, anything else is normal), weight and reps. */
const nextSet = (last?: LogSet): LogSet => ({
  ...ids(),
  kind: last?.kind === 'warmup' ? 'warmup' : 'normal',
  weightKg: last?.weightKg ?? '',
  reps: last?.reps ?? '',
  completedAt: null,
  rest: noTarget,
});

/** Adds a catalog exercise at the end, with one empty set. */
export const addExercise = (workout: LogWorkout, exerciseId: string): LogWorkout => ({
  ...workout,
  exercises: [
    ...workout.exercises,
    { ...ids(), exerciseId, supersetGroup: null, notes: null, restS: null, sets: [nextSet()] },
  ],
});

export const removeExercise = (workout: LogWorkout, exerciseId: string): LogWorkout => ({
  ...workout,
  exercises: workout.exercises.filter((e) => e.id !== exerciseId),
});

const editExercise = (workout: LogWorkout, id: string, change: (e: LogExercise) => LogExercise): LogWorkout => ({
  ...workout,
  exercises: workout.exercises.map((e) => (e.id === id ? change(e) : e)),
});

/** Adds a set at the end of the exercise, copying the last one's values. */
export const addSet = (workout: LogWorkout, exerciseId: string): LogWorkout =>
  editExercise(workout, exerciseId, (e) => ({ ...e, sets: [...e.sets, nextSet(e.sets.at(-1))] }));

export const removeSet = (workout: LogWorkout, exerciseId: string, setId: string): LogWorkout =>
  editExercise(workout, exerciseId, (e) => ({ ...e, sets: e.sets.filter((s) => s.id !== setId) }));

export const updateSet = (
  workout: LogWorkout,
  exerciseId: string,
  setId: string,
  change: Partial<Pick<LogSet, 'weightKg' | 'reps' | 'completedAt'>>,
): LogWorkout =>
  editExercise(workout, exerciseId, (e) => ({
    ...e,
    sets: e.sets.map((s) => (s.id === setId ? { ...s, ...change } : s)),
  }));

export const restAfter = (exercise: LogExercise) => exercise.restS ?? DEFAULT_REST_S;

/** A set field for the contract: null when empty, NaN when malformed (e.g. `10O`) so it fails validation. */
const setNumber = (value: string, integer: boolean) =>
  value.trim() === '' ? null : (parseNumber(value, integer) ?? Number.NaN);

type Upsert = Extract<SyncMutation, { op: 'upsert' }>;

const upsert = (entity: string, item: { id: string; mutationId: string }, payload: object): Upsert => ({
  mutationId: item.mutationId,
  entity,
  entityId: item.id,
  op: 'upsert',
  payload: payload as Record<string, unknown>,
});

/**
 * Prepares the snapshot to persist and its sync pushes. The completion gets its own request because
 * sync processes each mutation independently, even within a batch. Null means the draft is invalid.
 */
export function prepareWorkoutFinish(workout: LogWorkout, endedAt: Date) {
  const finish = workout.finish ?? {
    mutationId: uuid(),
    endedAt: new Date(Math.max(endedAt.getTime(), Date.parse(workout.startedAt))).toISOString(),
  };
  const data = WorkoutData.safeParse({
    routineId: workout.routineId,
    title: workout.title,
    startedAt: workout.startedAt,
    endedAt: finish.endedAt,
    timeZone: workout.timeZone,
    source: 'web',
    recordingMode: 'none',
    healthkitSaveOwner: 'none',
  });
  if (!data.success) return null;
  const mutations = [upsert('workout', workout, { ...data.data, endedAt: null })];
  for (const [index, exercise] of workout.exercises.entries()) {
    const exerciseData = WorkoutExerciseData.safeParse({
      workoutId: workout.id,
      exerciseId: exercise.exerciseId,
      sortOrder: index,
      supersetGroup: exercise.supersetGroup,
      notes: exercise.notes,
    });
    if (!exerciseData.success) return null;
    mutations.push(upsert('workout_exercise', exercise, exerciseData.data));
    for (const [setIndex, set] of exercise.sets.entries()) {
      const setData = WorkoutSetData.safeParse({
        workoutExerciseId: exercise.id,
        sortOrder: setIndex,
        kind: set.kind,
        weightKg: setNumber(set.weightKg, false),
        reps: setNumber(set.reps, true),
        completedAt: set.completedAt,
        ...set.rest,
      });
      if (!setData.success) return null;
      mutations.push(upsert('workout_set', set, setData.data));
    }
  }
  const batches: Upsert[][] = [];
  for (let i = 0; i < mutations.length; i += SYNC_PUSH_MAX) batches.push(mutations.slice(i, i + SYNC_PUSH_MAX));
  // A sync create starts at version 1 (ADR-0004). Use it to avoid overwriting a concurrent edit or deletion.
  batches.push([
    { ...upsert('workout', { id: workout.id, mutationId: finish.mutationId }, data.data), baseVersion: 1 },
  ]);
  return { workout: { ...workout, finish }, batches };
}

/** Stop on any failed request or mutation before submitting subsequent batches. */
export async function uploadWorkout(
  batches: readonly Upsert[][],
  push: (mutations: Upsert[]) => Promise<Outcome<string[]>>,
): Promise<Outcome<true>> {
  for (const mutations of batches) {
    const result = await push(mutations);
    if (!result.ok) return result;
    if (result.data.includes('consent_required')) return { ok: false, error: 'consent_required' };
    if (result.data.length !== mutations.length || result.data.some((status) => status !== 'applied'))
      return { ok: false, error: 'unavailable' };
  }
  return { ok: true, data: true };
}

const storageKey = (userId: string) => `enduva.workout-log.${userId}`;

/** The account's workout in progress in this browser, or null (none, storage blocked or unreadable). */
export function loadWorkout(userId: string): LogWorkout | null {
  try {
    const raw = localStorage.getItem(storageKey(userId));
    const parsed = raw === null ? null : (JSON.parse(raw) as Partial<LogWorkout> | null);
    return typeof parsed?.id === 'string' && Array.isArray(parsed.exercises) ? (parsed as LogWorkout) : null;
  } catch {
    return null;
  }
}

/** Keeps the workout in progress (null: drops it). Without storage it lives only as long as the page. */
export function storeWorkout(userId: string, workout: LogWorkout | null): void {
  try {
    if (workout === null) localStorage.removeItem(storageKey(userId));
    else localStorage.setItem(storageKey(userId), JSON.stringify(workout));
  } catch {
    // Private mode or full storage: the workout stays in memory.
  }
}
