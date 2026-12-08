import {
  type HevyRoutineDrop,
  hevyRoutineDrops,
  ROUTINE_MAX_EXERCISES,
  ROUTINE_MAX_SETS,
  type RoutineTargetSet,
} from '@enduva/contracts';
import { STRENGTH_MAX_EXERCISES } from '@enduva/db';

import type { HevyExerciseTemplate, HevyRoutine, HevyRoutineSet, HevySet, HevyWorkout } from './hevy-api.js';

// Hevy → Enduva (#293), pure. A Hevy workout becomes an Enduva workout with its exercises and sets; values outside what
// Enduva stores (the database's checks) are dropped rather than failing the import. Hevy exercises map onto the library
// by title (a reviewed table, then name matching); the rest become the user's custom exercises.

export type SetKind = 'normal' | 'warmup' | 'drop' | 'failure';

export interface MappedSet {
  readonly sortOrder: number;
  readonly kind: SetKind;
  readonly weightKg: number | null;
  readonly reps: number | null;
  readonly durationS: number | null;
  readonly distanceM: number | null;
  readonly rpe: number | null;
  /** Hevy saves only completed sets: the workout's end. */
  readonly completedAt: string;
}

export interface MappedExercise {
  readonly templateId: string;
  readonly title: string;
  readonly sortOrder: number;
  readonly supersetGroup: number | null;
  readonly notes: string | null;
  readonly sets: readonly MappedSet[];
}

export interface MappedWorkout {
  readonly title: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly notes: string | null;
  readonly exercises: readonly MappedExercise[];
}

const inRange = (value: number | null | undefined, min: number, max: number) =>
  value === null || value === undefined || !Number.isFinite(value) || value < min || value > max ? null : value;

/** Trimmed, cut to `max` code points (what Postgres's length() counts), null when blank. */
export function text(value: string | null | undefined, max: number): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : Array.from(trimmed).slice(0, max).join('').trimEnd();
}

/** A lookup of an upstream string: own keys only, so `toString` or `__proto__` fall back like any unknown value. */
const own = <V>(table: Readonly<Record<string, V>>, key: string | null | undefined): V | undefined =>
  key !== null && key !== undefined && Object.hasOwn(table, key) ? table[key] : undefined;

const SET_KINDS: Readonly<Record<string, SetKind>> = {
  normal: 'normal',
  warmup: 'warmup',
  dropset: 'drop',
  failure: 'failure',
};

function mapSet(set: HevySet, sortOrder: number, completedAt: string): MappedSet {
  const reps = inRange(set.reps, 0, 10_000);
  return {
    sortOrder,
    kind: own(SET_KINDS, set.type) ?? 'normal',
    weightKg: inRange(set.weight_kg, 0, 1000),
    reps: reps === null ? null : Math.round(reps),
    durationS: inRange(set.duration_seconds, 0, 1e6),
    distanceM: inRange(set.distance_meters, 0, 1e6),
    rpe: inRange(set.rpe, 1, 10),
    completedAt,
  };
}

export function mapWorkout(workout: HevyWorkout): MappedWorkout {
  const startedAt = new Date(workout.start_time).toISOString();
  // A workout can't end before it started.
  const endedAt = new Date(Math.max(Date.parse(workout.end_time), Date.parse(startedAt))).toISOString();
  const exercises = [...workout.exercises]
    .sort((a, b) => a.index - b.index)
    .slice(0, STRENGTH_MAX_EXERCISES)
    .map((exercise, sortOrder) => ({
      templateId: exercise.exercise_template_id,
      title: text(exercise.title, 120) ?? exercise.exercise_template_id,
      sortOrder,
      // Enduva stores the group as a smallint.
      supersetGroup: Number.isInteger(exercise.superset_id) ? inRange(exercise.superset_id, 0, 100) : null,
      notes: text(exercise.notes, 4000),
      sets: [...exercise.sets].sort((a, b) => a.index - b.index).map((set, index) => mapSet(set, index, endedAt)),
    }));
  return {
    title: text(workout.title, 200) ?? 'Hevy',
    startedAt,
    endedAt,
    notes: text(workout.description, 4000),
    exercises,
  };
}

export interface MappedRoutineExercise {
  readonly templateId: string;
  readonly title: string;
  readonly supersetGroup: number | null;
  readonly restS: number | null;
  readonly notes: string | null;
  readonly sets: readonly RoutineTargetSet[];
}

export interface MappedRoutine {
  readonly name: string;
  readonly notes: string | null;
  readonly exercises: readonly MappedRoutineExercise[];
  /** What Enduva routines can't hold, in `hevyRoutineDrops` order. */
  readonly dropped: readonly HevyRoutineDrop[];
}

const wholeReps = (value: number | null | undefined) => {
  const reps = inRange(value, 0, 10_000);
  return reps === null ? null : Math.round(reps);
};

function mapTargetSet(set: HevyRoutineSet, dropped: Set<HevyRoutineDrop>): RoutineTargetSet {
  if (set.custom_metric !== null && set.custom_metric !== undefined) dropped.add('custom_metric');
  const start = wholeReps(set.rep_range?.start);
  const end = wholeReps(set.rep_range?.end);
  const reps = start ?? end ?? wholeReps(set.reps);
  const rpe = inRange(set.rpe, 1, 10);
  return {
    kind: own(SET_KINDS, set.type) ?? 'normal',
    reps,
    repsMax: start !== null && end !== null && end > start ? end : null,
    weightKg: inRange(set.weight_kg, 0, 1000),
    durationS: inRange(set.duration_seconds, 0, 1e6),
    distanceM: inRange(set.distance_meters, 0, 1e6),
    // Enduva keeps RPE in half steps.
    rpe: rpe === null ? null : Math.round(rpe * 2) / 2,
  };
}

/**
 * A Hevy routine as an Enduva routine, its exercises still Hevy templates. What doesn't fit is dropped and named in
 * `dropped`; texts are cut to Enduva's lengths like the workout import does.
 */
export function mapRoutine(routine: HevyRoutine): MappedRoutine {
  const dropped = new Set<HevyRoutineDrop>();
  if (routine.folder_id !== null && routine.folder_id !== undefined) dropped.add('folder');
  if (routine.exercises.length > ROUTINE_MAX_EXERCISES) dropped.add('limits');
  const exercises = [...routine.exercises]
    .sort((a, b) => a.index - b.index)
    .slice(0, ROUTINE_MAX_EXERCISES)
    .map((exercise) => {
      if (exercise.sets.length > ROUTINE_MAX_SETS) dropped.add('limits');
      const rest = inRange(exercise.rest_seconds, 0, 1e6);
      if (rest !== null && rest > 3600) dropped.add('limits');
      return {
        templateId: exercise.exercise_template_id,
        title: text(exercise.title, 120) ?? exercise.exercise_template_id,
        supersetGroup: Number.isInteger(exercise.superset_id) ? inRange(exercise.superset_id, 0, 100) : null,
        restS: rest === null || rest > 3600 ? null : Math.round(rest),
        notes: text(exercise.notes, 1000),
        sets: [...exercise.sets]
          .sort((a, b) => a.index - b.index)
          .slice(0, ROUTINE_MAX_SETS)
          .map((set) => mapTargetSet(set, dropped)),
      };
    });
  return {
    name: text(routine.title, 100) ?? 'Hevy',
    notes: text(routine.notes, 4000),
    exercises,
    dropped: hevyRoutineDrops.filter((drop) => dropped.has(drop)),
  };
}

/**
 * Hevy's built-in exercises (titled `Name (Equipment)`) whose library counterpart a plain name match misses, by
 * lower-case title → library slug (packages/db, free-exercise-db). Reviewed by hand; extend as users report misses.
 */
export const HEVY_LIBRARY_SLUGS: Readonly<Record<string, string>> = {
  'bench press (barbell)': 'barbell-bench-press-medium-grip',
  'bench press (dumbbell)': 'dumbbell-bench-press',
  'incline bench press (dumbbell)': 'incline-dumbbell-press',
  'decline bench press (barbell)': 'decline-barbell-bench-press',
  'bench press - close grip (barbell)': 'close-grip-barbell-bench-press',
  'chest press (machine)': 'machine-bench-press',
  'chest fly (dumbbell)': 'dumbbell-flyes',
  'butterfly (pec deck)': 'butterfly',
  'cable fly crossovers': 'cable-crossover',
  'push up': 'pushups',
  'squat (barbell)': 'barbell-squat',
  'full squat': 'barbell-full-squat',
  'front squat': 'front-squat-clean-grip',
  'goblet squat': 'goblet-squat',
  'hack squat (machine)': 'hack-squat',
  'squat (smith machine)': 'smith-machine-squat',
  'leg press (machine)': 'leg-press',
  'leg extension (machine)': 'leg-extensions',
  'lying leg curl (machine)': 'lying-leg-curls',
  'standing calf raise (machine)': 'standing-calf-raises',
  'lunge (dumbbell)': 'dumbbell-lunges',
  'bulgarian split squat': 'split-squat-with-dumbbells',
  'hip thrust (barbell)': 'barbell-hip-thrust',
  'deadlift (barbell)': 'barbell-deadlift',
  'romanian deadlift (barbell)': 'romanian-deadlift',
  'sumo deadlift': 'sumo-deadlift',
  'deadlift (trap bar)': 'trap-bar-deadlift',
  'rack pull': 'rack-pulls',
  'good morning (barbell)': 'good-morning',
  'pull up': 'pullups',
  'chin up': 'chin-up',
  'lat pulldown (cable)': 'wide-grip-lat-pulldown',
  'seated cable row - v grip (cable)': 'seated-cable-rows',
  'bent over row (barbell)': 'bent-over-barbell-row',
  't bar row': 't-bar-row-with-handle',
  'inverted row': 'inverted-row',
  'straight arm lat pulldown (cable)': 'straight-arm-pulldown',
  'face pull': 'face-pull',
  'overhead press (barbell)': 'standing-military-press',
  'shoulder press (dumbbell)': 'dumbbell-shoulder-press',
  'seated overhead press (dumbbell)': 'seated-dumbbell-press',
  'arnold press (dumbbell)': 'arnold-dumbbell-press',
  'lateral raise (dumbbell)': 'side-lateral-raise',
  'rear delt reverse fly (dumbbell)': 'reverse-flyes',
  'shrug (barbell)': 'barbell-shrug',
  'shrug (dumbbell)': 'dumbbell-shrug',
  'bicep curl (barbell)': 'barbell-curl',
  'bicep curl (dumbbell)': 'dumbbell-bicep-curl',
  'hammer curl (dumbbell)': 'hammer-curls',
  'preacher curl (barbell)': 'preacher-curl',
  'skullcrusher (barbell)': 'lying-triceps-press',
  'triceps pushdown': 'triceps-pushdown',
  'triceps rope pushdown': 'triceps-pushdown-rope-attachment',
  'overhead triceps extension (cable)': 'overhead-triceps',
  'triceps dip': 'dips-triceps-version',
  plank: 'plank',
  crunch: 'crunches',
  'cable crunch': 'cable-crunch',
  'hanging leg raise': 'hanging-leg-raise',
  'russian twist (weighted)': 'russian-twist',
  'russian twist (bodyweight)': 'russian-twist',
};

/** The library slug of a lower-case Hevy title from the reviewed table, if any. */
export const librarySlug = (lowerTitle: string): string | undefined => own(HEVY_LIBRARY_SLUGS, lowerTitle);

/**
 * Library names (lower case) a Hevy title may match, best first: the title itself, then `Equipment Name` for Hevy's
 * `Name (Equipment)`, which is how the library names most equipment variants ("Barbell Squat").
 */
export function libraryNames(title: string): string[] {
  const lower = title.trim().toLowerCase();
  const match = /^(.+?)\s*\(([^()]+)\)$/.exec(lower);
  return match === null ? [lower] : [lower, `${match[2]} ${match[1]}`];
}

type ExerciseType =
  | 'weight_reps'
  | 'bodyweight_reps'
  | 'weighted_bodyweight'
  | 'assisted_bodyweight'
  | 'duration'
  | 'distance_duration';
type Equipment = 'none' | 'barbell' | 'dumbbell' | 'kettlebell' | 'machine' | 'bands' | 'other';
type Muscle =
  | 'abdominals'
  | 'abductors'
  | 'adductors'
  | 'biceps'
  | 'calves'
  | 'chest'
  | 'forearms'
  | 'glutes'
  | 'hamstrings'
  | 'lats'
  | 'lower_back'
  | 'middle_back'
  | 'neck'
  | 'quadriceps'
  | 'shoulders'
  | 'traps'
  | 'triceps';

const TYPES: Readonly<Record<string, ExerciseType>> = {
  weight_reps: 'weight_reps',
  reps_only: 'bodyweight_reps',
  bodyweight_reps: 'weighted_bodyweight',
  bodyweight_assisted_reps: 'assisted_bodyweight',
  duration: 'duration',
  weight_duration: 'duration',
  distance_duration: 'distance_duration',
  short_distance_weight: 'weight_reps',
};
const EQUIPMENT: Readonly<Record<string, Equipment>> = {
  none: 'none',
  barbell: 'barbell',
  dumbbell: 'dumbbell',
  kettlebell: 'kettlebell',
  machine: 'machine',
  resistance_band: 'bands',
};
const MUSCLES: ReadonlySet<string> = new Set<Muscle>([
  'abdominals',
  'abductors',
  'adductors',
  'biceps',
  'calves',
  'chest',
  'forearms',
  'glutes',
  'hamstrings',
  'lats',
  'lower_back',
  'middle_back',
  'neck',
  'quadriceps',
  'shoulders',
  'traps',
  'triceps',
]);
const muscle = (name: string | null | undefined): Muscle | undefined => {
  const mapped = name === 'upper_back' ? 'middle_back' : name;
  return mapped !== null && mapped !== undefined && MUSCLES.has(mapped) ? (mapped as Muscle) : undefined;
};

export interface CustomExercise {
  readonly name: string;
  readonly type: ExerciseType;
  readonly equipment: Equipment;
  readonly primaryMuscles: readonly Muscle[];
  readonly secondaryMuscles: readonly Muscle[];
}

/**
 * The custom exercise for a Hevy exercise the library lacks, from its template, or from its title alone when Hevy has
 * no template for it (a deleted custom exercise). Cardio, full body and other muscle groups have no Enduva counterpart.
 */
export function customExercise(title: string, template: HevyExerciseTemplate | undefined): CustomExercise {
  const primary = muscle(template?.primary_muscle_group);
  const primaryMuscles = primary === undefined ? [] : [primary];
  const secondaryMuscles = [
    ...new Set((template?.secondary_muscle_groups ?? []).map(muscle).filter((m) => m !== undefined)),
  ].filter((m) => m !== primary);
  return {
    name: text(template?.title, 120) ?? text(title, 120) ?? 'Hevy',
    type: own(TYPES, template?.type) ?? 'weight_reps',
    equipment: own(EQUIPMENT, template?.equipment) ?? 'other',
    primaryMuscles,
    secondaryMuscles,
  };
}
