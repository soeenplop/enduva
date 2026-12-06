// Volume limits of a generated training program (task 2.11). An AI-generated program is only a proposal: before a
// user sees it, the server checks it against these limits and repairs it deterministically (clamp, trim, drop), so a
// program that leaves the server always passes `programViolations`. The limits are conservative sanity bounds per
// experience level, not a training prescription: weekly sets per muscle stay within the commonly cited 10–20 range.

export const trainingExperiences = ['beginner', 'intermediate', 'advanced'] as const;
export type TrainingExperience = (typeof trainingExperiences)[number];

export interface VolumeLimits {
  readonly maxExercisesPerSession: number;
  readonly maxSetsPerExercise: number;
  readonly maxSetsPerSession: number;
  /** Working sets per week per primary muscle, summed over all sessions (each session is done once a week). */
  readonly maxWeeklySetsPerMuscle: number;
}

export const VOLUME_LIMITS: Readonly<Record<TrainingExperience, VolumeLimits>> = {
  beginner: { maxExercisesPerSession: 6, maxSetsPerExercise: 4, maxSetsPerSession: 18, maxWeeklySetsPerMuscle: 12 },
  intermediate: { maxExercisesPerSession: 8, maxSetsPerExercise: 5, maxSetsPerSession: 24, maxWeeklySetsPerMuscle: 18 },
  advanced: { maxExercisesPerSession: 10, maxSetsPerExercise: 6, maxSetsPerSession: 30, maxWeeklySetsPerMuscle: 22 },
};

/** Bounds every level shares. */
export const PROGRAM_BOUNDS = {
  minDaysPerWeek: 1,
  maxDaysPerWeek: 6,
  minReps: 1,
  maxReps: 30,
  minRestS: 30,
  maxRestS: 300,
} as const;

/** One exercise of a planned session: `sets` working sets of `reps` (to `repsMax`, a range) with `restS` rest. */
export interface PlannedExercise {
  readonly exerciseId: string;
  readonly sets: number;
  readonly reps: number;
  readonly repsMax: number | null;
  readonly restS: number;
}

export interface PlannedSession {
  readonly name: string;
  readonly exercises: readonly PlannedExercise[];
}

/** The primary muscles of an exercise, or `undefined` if it is not one the program may use. */
export type MusclesOf = (exerciseId: string) => readonly string[] | undefined;

export type ProgramViolation =
  | { readonly kind: 'session_count'; readonly sessions: number }
  | { readonly kind: 'empty_session'; readonly session: number }
  | { readonly kind: 'unknown_exercise'; readonly session: number; readonly exerciseId: string }
  | { readonly kind: 'duplicate_exercise'; readonly session: number; readonly exerciseId: string }
  | { readonly kind: 'exercises_per_session'; readonly session: number; readonly count: number }
  | { readonly kind: 'sets_per_exercise'; readonly session: number; readonly exerciseId: string; readonly sets: number }
  | { readonly kind: 'reps'; readonly session: number; readonly exerciseId: string }
  | { readonly kind: 'rest'; readonly session: number; readonly exerciseId: string }
  | { readonly kind: 'sets_per_session'; readonly session: number; readonly sets: number }
  | { readonly kind: 'weekly_sets_per_muscle'; readonly muscle: string; readonly sets: number };

const between = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(value)));
const sessionSets = (session: PlannedSession) => session.exercises.reduce((sum, e) => sum + e.sets, 0);

/** Working sets per week per primary muscle. */
export function weeklySetsPerMuscle(sessions: readonly PlannedSession[], musclesOf: MusclesOf): Map<string, number> {
  const totals = new Map<string, number>();
  for (const session of sessions)
    for (const exercise of session.exercises)
      for (const muscle of musclesOf(exercise.exerciseId) ?? [])
        totals.set(muscle, (totals.get(muscle) ?? 0) + exercise.sets);
  return totals;
}

/** Everything that breaks the limits; empty for a valid program of at most `daysPerWeek` sessions. */
export function programViolations(
  sessions: readonly PlannedSession[],
  daysPerWeek: number,
  limits: VolumeLimits,
  musclesOf: MusclesOf,
): ProgramViolation[] {
  const { minReps, maxReps, minRestS, maxRestS } = PROGRAM_BOUNDS;
  const violations: ProgramViolation[] = [];
  if (sessions.length === 0 || sessions.length > daysPerWeek)
    violations.push({ kind: 'session_count', sessions: sessions.length });
  sessions.forEach((session, index) => {
    if (session.exercises.length === 0) violations.push({ kind: 'empty_session', session: index });
    if (session.exercises.length > limits.maxExercisesPerSession)
      violations.push({ kind: 'exercises_per_session', session: index, count: session.exercises.length });
    const seen = new Set<string>();
    for (const { exerciseId, sets, reps, repsMax, restS } of session.exercises) {
      const at = { session: index, exerciseId };
      if (musclesOf(exerciseId) === undefined) violations.push({ kind: 'unknown_exercise', ...at });
      if (seen.has(exerciseId)) violations.push({ kind: 'duplicate_exercise', ...at });
      seen.add(exerciseId);
      if (!between(sets, 1, limits.maxSetsPerExercise)) violations.push({ kind: 'sets_per_exercise', ...at, sets });
      if (!between(reps, minReps, maxReps) || (repsMax !== null && !between(repsMax, reps + 1, maxReps)))
        violations.push({ kind: 'reps', ...at });
      if (!between(restS, minRestS, maxRestS)) violations.push({ kind: 'rest', ...at });
    }
    const total = sessionSets(session);
    if (total > limits.maxSetsPerSession) violations.push({ kind: 'sets_per_session', session: index, sets: total });
  });
  for (const [muscle, sets] of weeklySetsPerMuscle(sessions, musclesOf))
    if (sets > limits.maxWeeklySetsPerMuscle) violations.push({ kind: 'weekly_sets_per_muscle', muscle, sets });
  return violations;
}

/** Takes one set off the exercise at `index` of `exercises`, dropping it when none is left. */
function dropSet(exercises: PlannedExercise[], index: number): void {
  const exercise = exercises[index]!;
  if (exercise.sets <= 1) exercises.splice(index, 1);
  else exercises[index] = { ...exercise, sets: exercise.sets - 1 };
}

/** The index of the exercise with the most sets among those `matches` accepts, the last one on a tie; -1 if none. */
function mostSets(exercises: readonly PlannedExercise[], matches: (exercise: PlannedExercise) => boolean): number {
  let best = -1;
  exercises.forEach((exercise, index) => {
    if (matches(exercise) && (best === -1 || exercise.sets >= exercises[best]!.sets)) best = index;
  });
  return best;
}

/**
 * Repairs a program so that it passes `programViolations` (unless nothing usable is left: then it returns no
 * sessions). Deterministic, in this order: unknown and repeated exercises are dropped; sets, reps and rest are
 * clamped (a rep range that isn't one becomes a fixed target); sessions are cut to `maxExercisesPerSession` and to
 * `daysPerWeek`; then sets come off, one at a time from the exercise with the most, until each session and each
 * muscle's week are within limits. Empty sessions are dropped.
 */
export function fitProgramToLimits(
  sessions: readonly PlannedSession[],
  daysPerWeek: number,
  limits: VolumeLimits,
  musclesOf: MusclesOf,
): PlannedSession[] {
  const { minReps, maxReps, minRestS, maxRestS } = PROGRAM_BOUNDS;
  const fitted = sessions.map((session) => {
    const seen = new Set<string>();
    const exercises: PlannedExercise[] = [];
    for (const exercise of session.exercises) {
      if (musclesOf(exercise.exerciseId) === undefined || seen.has(exercise.exerciseId)) continue;
      seen.add(exercise.exerciseId);
      const reps = clamp(exercise.reps, minReps, maxReps);
      const repsMax = exercise.repsMax === null ? null : clamp(exercise.repsMax, minReps, maxReps);
      exercises.push({
        exerciseId: exercise.exerciseId,
        sets: clamp(exercise.sets, 1, limits.maxSetsPerExercise),
        reps,
        repsMax: repsMax !== null && repsMax > reps ? repsMax : null,
        restS: clamp(exercise.restS, minRestS, maxRestS),
      });
    }
    exercises.splice(limits.maxExercisesPerSession);
    while (sessionSets({ name: session.name, exercises }) > limits.maxSetsPerSession)
      dropSet(
        exercises,
        mostSets(exercises, () => true),
      );
    return { name: session.name, exercises };
  });
  fitted.splice(daysPerWeek);
  for (;;) {
    const over = [...weeklySetsPerMuscle(fitted, musclesOf)].find(([, sets]) => sets > limits.maxWeeklySetsPerMuscle);
    if (over === undefined) break;
    const hits = (exercise: PlannedExercise) => musclesOf(exercise.exerciseId)!.includes(over[0]);
    // The last session that trains the muscle gives up a set.
    const session = fitted.findLast((s) => s.exercises.some(hits))!;
    dropSet(session.exercises, mostSets(session.exercises, hits));
  }
  return fitted.filter((session) => session.exercises.length > 0);
}
