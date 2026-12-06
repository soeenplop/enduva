// Progression suggestions (task 2.11): plain double progression over the last session of an exercise. Deterministic on
// purpose: the rule is well known and explainable, needs no AI call (cost, consent, latency) and gives the same answer
// every time. Within the target rep range, reps go up first; once every working set at the working weight reaches the
// top of the range, the weight goes up by one increment and reps start again at the bottom.
import { isWorkingSet, type StrengthSet } from './sets.js';

/** The smallest usual weight step per equipment, in kg; 2.5 kg for anything else. */
const INCREMENT_KG: Readonly<Record<string, number>> = { dumbbell: 2, kettlebell: 4, bands: 0, none: 0 };

export function progressionIncrementKg(equipment: string): number {
  return INCREMENT_KG[equipment] ?? 2.5;
}

/** The rep target of an exercise: `reps`, or the range `reps`–`repsMax`. */
export interface RepTarget {
  readonly reps: number;
  readonly repsMax: number | null;
}

export type ProgressionAction =
  /** Every working set reached the top of the range: next time, more weight and reps from the bottom. */
  | 'increase_weight'
  /** Within the range: same weight, one more rep. */
  | 'add_reps'
  /** Below the range: same weight, aim for the bottom of the range again. */
  | 'hold'
  /** No completed working set with reps yet. */
  | 'no_history';

export interface ProgressionSuggestion {
  readonly action: ProgressionAction;
  /** `null` for a bodyweight exercise or without history. */
  readonly weightKg: number | null;
  /** `null` without history. */
  readonly reps: number | null;
}

const round = (kg: number) => Math.round(kg * 100) / 100;

/**
 * The suggestion for the next session from `lastSets`, the sets of the most recent session of the exercise (see
 * `previousExerciseSets`). Only completed working sets with reps count; the working weight is the heaviest of them,
 * and only the sets at that weight decide. Without weight (bodyweight), or with an increment of 0, progression is by
 * reps only, past the top of the range. With `assisted` (assisted bodyweight), the weight is the assistance: the working
 * weight is the least assistance (the hardest sets, explicit 0 kg included) and progress takes an increment off it.
 */
export function suggestProgression(
  lastSets: readonly StrengthSet[],
  target: RepTarget,
  incrementKg: number,
  { assisted = false }: { readonly assisted?: boolean } = {},
): ProgressionSuggestion {
  const sets = lastSets.filter((set) => isWorkingSet(set) && set.reps !== null && set.reps > 0);
  if (sets.length === 0) return { action: 'no_history', weightKg: null, reps: null };
  const weights = sets.map((set) => set.weightKg ?? 0);
  const top = assisted ? Math.min(...weights) : Math.max(...weights);
  const minReps = Math.min(...sets.filter((_, i) => weights[i] === top).map((set) => set.reps!));
  const weightKg = top > 0 ? round(top) : null;
  const ceiling = target.repsMax ?? target.reps;
  if (minReps < target.reps) return { action: 'hold', weightKg, reps: target.reps };
  if (minReps < ceiling) return { action: 'add_reps', weightKg, reps: minReps + 1 };
  if (weightKg === null || incrementKg <= 0) return { action: 'add_reps', weightKg, reps: minReps + 1 };
  const next = assisted ? Math.max(0, weightKg - incrementKg) : weightKg + incrementKg;
  return { action: 'increase_weight', weightKg: round(next), reps: target.reps };
}
