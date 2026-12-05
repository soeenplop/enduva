import { estimateOneRepMax, isWorkingSet, totalVolumeKg } from '@enduva/domain';
import type { WorkoutExercise, WorkoutSummary } from '@enduva/contracts';
import { formatClock, formatFullStart } from '../activities/format';
import { m } from '../paraglide/messages.js';

// Strength figures for the workout history (task 2.4e), from the domain functions (task 2.3): volume counts completed
// working sets (no warm-ups), the estimated 1RM is the best Epley estimate among them.

export interface ExerciseSummary {
  readonly volumeKg: number;
  readonly bestOneRepMaxKg: number | null;
  readonly workingSets: number;
}

export function summarizeExercise(exercise: Pick<WorkoutExercise, 'sets'>): ExerciseSummary {
  const working = exercise.sets.filter(isWorkingSet);
  let best: number | null = null;
  for (const set of working) {
    if (set.weightKg === null || set.reps === null) continue;
    const estimate = estimateOneRepMax(set.weightKg, set.reps);
    if (estimate !== null && (best === null || estimate > best)) best = estimate;
  }
  return { volumeKg: totalVolumeKg(exercise.sets), bestOneRepMaxKg: best, workingSets: working.length };
}

export const workoutVolumeKg = (exercises: readonly Pick<WorkoutExercise, 'sets'>[]) =>
  totalVolumeKg(exercises.flatMap((exercise) => exercise.sets));

/** Kilograms with one decimal below 100, whole above, grouped for the locale. */
export const formatKg = (kg: number, locale: string) =>
  `${new Intl.NumberFormat(locale, { maximumFractionDigits: kg < 100 ? 1 : 0 }).format(kg)} kg`;

/** How long the workout took, or that it is still running. */
export const workoutDuration = (workout: Pick<WorkoutSummary, 'startedAt' | 'endedAt'>) =>
  workout.endedAt === null
    ? m.workouts_in_progress()
    : formatClock((Date.parse(workout.endedAt) - Date.parse(workout.startedAt)) / 1000);

/**
 * The workout's start in its own time zone. The zone is a device's free-text IANA name; one this browser or server
 * doesn't know falls back to UTC instead of failing the page.
 */
export function formatWorkoutStart(startedAt: string, locale: string, timeZone: string): string {
  try {
    return formatFullStart(startedAt, locale, timeZone);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return formatFullStart(startedAt, locale, 'UTC');
  }
}
