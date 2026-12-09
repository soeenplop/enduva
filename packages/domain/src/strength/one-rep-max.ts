export type OneRepMaxFormula = 'epley' | 'brzycki';

/** Default formula for estimated 1RM. */
export const DEFAULT_ONE_REP_MAX_FORMULA: OneRepMaxFormula = 'epley';

/** Rep-based estimates get unreliable for high-rep sets, so estimates are only made up to this many reps. */
export const MAX_ONE_REP_MAX_REPS = 12;

/** Whether a set allows a rep-based estimate: weight > 0 and reps an integer in `1..MAX_ONE_REP_MAX_REPS`. */
function isEstimable(weightKg: number, reps: number): boolean {
  return (
    Number.isFinite(weightKg) && weightKg > 0 && Number.isInteger(reps) && reps >= 1 && reps <= MAX_ONE_REP_MAX_REPS
  );
}

/** Epley: `w × (1 + r / 30)`, or `null` outside the limits of `estimateOneRepMax`. */
export function epleyOneRepMax(weightKg: number, reps: number): number | null {
  return isEstimable(weightKg, reps) ? weightKg * (1 + reps / 30) : null;
}

/** Brzycki: `w × 36 / (37 − r)`, or `null` outside the limits of `estimateOneRepMax`. */
export function brzyckiOneRepMax(weightKg: number, reps: number): number | null {
  return isEstimable(weightKg, reps) ? (weightKg * 36) / (37 - reps) : null;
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
  if (!isEstimable(weightKg, reps)) return null;
  if (reps === 1) return weightKg;
  return formula === 'epley' ? epleyOneRepMax(weightKg, reps) : brzyckiOneRepMax(weightKg, reps);
}
