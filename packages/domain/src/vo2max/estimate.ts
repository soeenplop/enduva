import { DEFAULT_RESTING_HR, type Thresholds } from '../load/methods.js';

// VO2max estimate for sessions without a device value (task 1.13). Apple Watch values are imported as they are; this
// estimate only fills days without one and is always labelled `estimate`.
//
// Method `acsm_hrr`, two published relations:
// - The ACSM metabolic equation for level running: VO2 = 3.5 + 0.2 × speed (ml/kg/min, speed in m/min), valid for
//   running speeds above ~134 m/min (ACSM's Guidelines for Exercise Testing and Prescription).
// - %VO2 reserve ≈ %heart-rate reserve (Swain & Leutholtz 1997), so VO2max = 3.5 + (VO2 − 3.5) / %HRR.
//
// Limits: it assumes a steady effort on level ground, uses the session's averages (moving speed, mean HR), and
// inherits every error of HRmax and resting HR (the age-predicted HRmax alone is ±10 bpm). Hills, heat, drift and
// intervals push HR up for the same speed and the estimate down. Only runs of at least 20 minutes at a moderate to
// hard effort (50–95 % HRR) count; anything else gives no estimate. Treat it as a trend, not a lab value.

export type Vo2maxMethod = 'acsm_hrr';

/** Resting VO2 (1 MET) in ml/kg/min. */
export const RESTING_VO2 = 3.5;
/** Shortest moving time of a run that gets an estimate. */
export const VO2MAX_MIN_MOVING_S = 1200;
/** Running speeds the ACSM equation covers: from 8 km/h (134 m/min) up to a world-class pace. */
export const VO2MAX_SPEED_MPS = { min: 2.23, max: 6.5 } as const;
/** Efforts outside this share of the heart-rate reserve are too easy (noisy ratio) or anaerobic. */
export const VO2MAX_HRR_FRACTION = { min: 0.5, max: 0.95 } as const;
/** Estimates outside this range are implausible and dropped. */
export const VO2MAX_PLAUSIBLE = { min: 20, max: 90 } as const;

export interface Vo2maxSession {
  readonly sport: string;
  readonly durationS: number;
  readonly movingTimeS?: number;
  readonly distanceM?: number;
  readonly avgHeartRate?: number;
}

export interface Vo2maxEstimate {
  /** ml/kg/min, one decimal. */
  readonly value: number;
  readonly method: Vo2maxMethod;
}

/** The session's VO2max estimate, or null if the session or the thresholds don't allow one (see above). */
export function estimateVo2max(session: Vo2maxSession, thresholds: Thresholds): Vo2maxEstimate | null {
  const { hrMax } = thresholds;
  const hrRest = thresholds.hrRest ?? DEFAULT_RESTING_HR;
  const movingS = session.movingTimeS ?? session.durationS;
  if (session.sport !== 'run' || hrMax === undefined || hrMax <= hrRest) return null;
  if (session.distanceM === undefined || session.avgHeartRate === undefined || movingS < VO2MAX_MIN_MOVING_S)
    return null;
  const speedMps = session.distanceM / movingS;
  if (speedMps < VO2MAX_SPEED_MPS.min || speedMps > VO2MAX_SPEED_MPS.max) return null;
  const hrr = (session.avgHeartRate - hrRest) / (hrMax - hrRest);
  if (hrr < VO2MAX_HRR_FRACTION.min || hrr > VO2MAX_HRR_FRACTION.max) return null;
  const vo2 = RESTING_VO2 + 0.2 * speedMps * 60;
  const value = RESTING_VO2 + (vo2 - RESTING_VO2) / hrr;
  // NaN fails no comparison, so a non-finite input would slip past the range checks.
  if (!Number.isFinite(value) || value < VO2MAX_PLAUSIBLE.min || value > VO2MAX_PLAUSIBLE.max) return null;
  return { value: Math.round(value * 10) / 10, method: 'acsm_hrr' };
}
