export type OneRepMaxFormula = 'epley' | 'brzycki';

/** Default formula for estimated 1RM. */
export const DEFAULT_ONE_REP_MAX_FORMULA: OneRepMaxFormula = 'epley';

/** Rep-based estimates get unreliable for high-rep sets, so estimates are only made up to this many reps. */
export const MAX_ONE_REP_MAX_REPS = 12;

/** Epley: `w × (1 + r / 30)`. */
export function epleyOneRepMax(weightKg: number, reps: number): number {
  return weightKg * (1 + reps / 30);
}

/** Brzycki: `w × 36 / (37 − r)`. */
export function brzyckiOneRepMax(weightKg: number, reps: number): number {
  return (weightKg * 36) / (37 - reps);
}

/**
 * Estimated one-rep max in kg, or `null` when no sensible estimate exists: weight ≤ 0, reps not an integer in
 * `1..MAX_ONE_REP_MAX_REPS`. A single rep returns the lifted weight itself for every formula.
 */
export function estimateOneRepMax(
  weightKg: number,
  reps: number,
  formula: OneRepMaxFormula = DEFAULT_ONE_REP_MAX_FORMULA,
): number | null {
  if (!Number.isFinite(weightKg) || weightKg <= 0) return null;
  if (!Number.isInteger(reps) || reps < 1 || reps > MAX_ONE_REP_MAX_REPS) return null;
  if (reps === 1) return weightKg;
  return formula === 'epley' ? epleyOneRepMax(weightKg, reps) : brzyckiOneRepMax(weightKg, reps);
}
