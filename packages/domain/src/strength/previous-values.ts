import type { StrengthSet } from './sets.js';

/** One earlier workout's sets for a single exercise. */
export interface ExerciseHistoryEntry<S extends StrengthSet = StrengthSet> {
  readonly workoutId: string;
  readonly startedAt: string;
  /** Sets in their logged order (`workout_sets.index`). */
  readonly sets: readonly S[];
}

/**
 * "Previous values" for prefilling an exercise: the completed sets (warm-ups included, in logged order) of the most
 * recent workout that has at least one completed set of this exercise. Pass `excludeWorkoutId` to skip the workout
 * being logged. Returns `[]` when there is no history.
 */
export function previousExerciseSets<S extends StrengthSet>(
  history: readonly ExerciseHistoryEntry<S>[],
  excludeWorkoutId?: string,
): S[] {
  let latest: { startedAtMs: number; sets: S[] } | undefined;
  for (const entry of history) {
    if (entry.workoutId === excludeWorkoutId) continue;
    const completed = entry.sets.filter((set) => set.completedAt !== null);
    if (completed.length === 0) continue;
    const startedAtMs = Date.parse(entry.startedAt);
    if (latest === undefined || startedAtMs > latest.startedAtMs) latest = { startedAtMs, sets: completed };
  }
  return latest?.sets ?? [];
}
