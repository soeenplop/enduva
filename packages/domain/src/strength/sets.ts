/** Set kinds as stored in `workout_sets.kind`. */
export type StrengthSetKind = 'normal' | 'warmup' | 'drop' | 'failure';

/** Minimal view of a logged set (`workout_sets`). `null` means "not entered"; `completedAt: null` means not done. */
export interface StrengthSet {
  readonly kind: StrengthSetKind;
  readonly weightKg: number | null;
  readonly reps: number | null;
  readonly completedAt: string | null;
}

/** A set that counts towards volume and records: completed and not a warm-up. */
export function isWorkingSet(set: StrengthSet): boolean {
  return set.completedAt !== null && set.kind !== 'warmup';
}

/** Volume of one set in kg (weight × reps); 0 when weight or reps are missing or not positive. */
export function setVolumeKg(set: StrengthSet): number {
  const { weightKg, reps } = set;
  if (weightKg === null || reps === null || weightKg <= 0 || reps <= 0) return 0;
  return weightKg * reps;
}

/** Total volume in kg over the working sets (warm-ups and uncompleted sets are excluded). */
export function totalVolumeKg(sets: readonly StrengthSet[]): number {
  let total = 0;
  for (const set of sets) if (isWorkingSet(set)) total += setVolumeKg(set);
  return total;
}
