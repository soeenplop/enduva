import { DEFAULT_ONE_REP_MAX_FORMULA, estimateOneRepMax, type OneRepMaxFormula } from './one-rep-max.js';
import { isWorkingSet, setVolumeKg, type StrengthSet } from './sets.js';

/** Record kinds as stored in `personal_records.kind`. */
export type StrengthRecordKind = 'max_weight' | 'est_1rm' | 'max_volume_set' | 'max_reps';

export const STRENGTH_RECORD_KINDS: readonly StrengthRecordKind[] = [
  'max_weight',
  'est_1rm',
  'max_volume_set',
  'max_reps',
];

/** A set of one exercise, with the id and time the record would point to. */
export interface StrengthRecordSetInput extends StrengthSet {
  readonly setId: string;
}

export interface StrengthRecord {
  readonly kind: StrengthRecordKind;
  /** kg for `max_weight`/`est_1rm`/`max_volume_set`, reps for `max_reps`. */
  readonly value: number;
  readonly setId: string;
  /** The set's `completedAt`. */
  readonly achievedAt: string;
}

export type StrengthRecords = Partial<Record<StrengthRecordKind, StrengthRecord>>;

function recordValue(kind: StrengthRecordKind, set: StrengthSet, formula: OneRepMaxFormula): number | null {
  const { weightKg, reps } = set;
  switch (kind) {
    case 'max_weight':
      return weightKg !== null && weightKg > 0 && reps !== null && reps > 0 ? weightKg : null;
    case 'est_1rm':
      return weightKg !== null && reps !== null ? estimateOneRepMax(weightKg, reps, formula) : null;
    case 'max_volume_set': {
      const volume = setVolumeKg(set);
      return volume > 0 ? volume : null;
    }
    case 'max_reps':
      return reps !== null && reps > 0 ? reps : null;
  }
}

/**
 * Best value per record kind over the working sets of one exercise. Warm-ups and uncompleted sets never count. On
 * ties the earliest set wins, so a record keeps pointing at the set that first achieved it. Sets completed at the same
 * time are ordered by `setId`, so the result never depends on the input order.
 */
export function computeStrengthRecords(
  sets: readonly StrengthRecordSetInput[],
  formula: OneRepMaxFormula = DEFAULT_ONE_REP_MAX_FORMULA,
): StrengthRecords {
  const ordered = sets
    .flatMap((set) => (isWorkingSet(set) && set.completedAt !== null ? [{ set, achievedAt: set.completedAt }] : []))
    .toSorted(
      (a, b) =>
        Date.parse(a.achievedAt) - Date.parse(b.achievedAt) ||
        (a.set.setId < b.set.setId ? -1 : a.set.setId > b.set.setId ? 1 : 0),
    );
  const records: StrengthRecords = {};
  for (const { set, achievedAt } of ordered) {
    for (const kind of STRENGTH_RECORD_KINDS) {
      const value = recordValue(kind, set, formula);
      const current = records[kind];
      if (value !== null && (current === undefined || value > current.value)) {
        records[kind] = { kind, value, setId: set.setId, achievedAt };
      }
    }
  }
  return records;
}

/**
 * PR detection for a just-finished workout: the records of `newSets` that beat `previous` (strictly greater value).
 * Kinds without a previous record count as new.
 */
export function detectNewStrengthRecords(
  previous: StrengthRecords,
  newSets: readonly StrengthRecordSetInput[],
  formula?: OneRepMaxFormula,
): StrengthRecord[] {
  const candidates = computeStrengthRecords(newSets, formula);
  return STRENGTH_RECORD_KINDS.flatMap((kind) => {
    const candidate = candidates[kind];
    const prior = previous[kind];
    return candidate !== undefined && (prior === undefined || candidate.value > prior.value) ? [candidate] : [];
  });
}
