import type { OneRepMaxFormula } from './one-rep-max.js';
import type { ExerciseHistoryEntry } from './previous-values.js';
import {
  computeStrengthRecords,
  STRENGTH_RECORD_KINDS,
  type StrengthRecord,
  type StrengthRecordSetInput,
} from './records.js';
import { totalVolumeKg } from './sets.js';

/** One workout's bests for a single exercise: one point of the progress charts. */
export interface ExerciseProgressSession {
  readonly workoutId: string;
  readonly startedAt: string;
  /** Best estimated 1RM of the workout's working sets in kg; null when no set allows an estimate. */
  readonly estOneRepMaxKg: number | null;
  readonly maxWeightKg: number | null;
  /** Total volume of the working sets in kg. */
  readonly volumeKg: number;
  readonly maxReps: number | null;
}

/** An all-time record with the workout that holds it. */
export interface ExerciseProgressRecord extends StrengthRecord {
  readonly workoutId: string;
}

export interface ExerciseProgress {
  /** Oldest first; workouts without a completed working set of the exercise are left out. */
  readonly sessions: ExerciseProgressSession[];
  /** In `STRENGTH_RECORD_KINDS` order; kinds without a qualifying set are left out. */
  readonly records: ExerciseProgressRecord[];
}

/**
 * Progress of one exercise over its history: per-workout bests and volume for the charts, and the all-time records
 * (same rules as `computeStrengthRecords`: working sets only, the earliest set wins a tie).
 */
export function exerciseProgress(
  history: readonly ExerciseHistoryEntry<StrengthRecordSetInput>[],
  formula?: OneRepMaxFormula,
): ExerciseProgress {
  const workoutOfSet = new Map<string, string>();
  const sessions: ExerciseProgressSession[] = [];
  for (const { workoutId, startedAt, sets } of history) {
    for (const set of sets) workoutOfSet.set(set.setId, workoutId);
    const bests = computeStrengthRecords(sets, formula);
    if (Object.keys(bests).length === 0) continue;
    sessions.push({
      workoutId,
      startedAt,
      estOneRepMaxKg: bests.est_1rm?.value ?? null,
      maxWeightKg: bests.max_weight?.value ?? null,
      volumeKg: totalVolumeKg(sets),
      maxReps: bests.max_reps?.value ?? null,
    });
  }
  sessions.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  const all = computeStrengthRecords(
    history.flatMap((entry) => entry.sets),
    formula,
  );
  const records = STRENGTH_RECORD_KINDS.flatMap((kind) => {
    const record = all[kind];
    return record === undefined ? [] : [{ ...record, workoutId: workoutOfSet.get(record.setId)! }];
  });
  return { sessions, records };
}
