import { heldValues, RECORDING_GAP_S } from '../activity/stream.js';
import type { Sex } from '../nutrition/energy.js';
import {
  DEFAULT_RESTING_HR,
  LOAD_PER_HOUR_AT_THRESHOLD,
  type HeartRateInput,
  MAX_INTENSITY_FACTOR,
  type SessionLoad,
  type Thresholds,
  usesEstimate,
} from './methods.js';

// Banister's exponential TRIMP (TRIMP^exp, ADR-0006 → Load models): the default load model since #699. Each minute
// counts its heart-rate reserve, weighted exponentially so hard minutes count far more than easy ones.

/** The scale a user's loads, CTL, ATL and TSB are on (`profiles.load_model`). */
export type LoadModel = 'trimp' | 'tss';
export const loadModels = ['trimp', 'tss'] as const satisfies readonly LoadModel[];
/** New users and users who never chose one get TRIMP^exp (owner decision on #699, 2026-12-16). */
export const DEFAULT_LOAD_MODEL: LoadModel = 'trimp';

/** Banister's coefficients `a` and `b` of `a·e^(b·HRr)`. */
export interface TrimpCoefficients {
  readonly a: number;
  readonly b: number;
}

/** Banister (1991): men 0.64·e^(1.92·HRr), women 0.86·e^(1.67·HRr). */
export const TRIMP_COEFFICIENTS: Readonly<Record<Sex, TrimpCoefficients>> = {
  male: { a: 0.64, b: 1.92 },
  female: { a: 0.86, b: 1.67 },
};

/**
 * Without a known sex: the mean of both sets (a = 0.75, b = 1.795). It lies between the two curves (about 4 % above
 * the male and 3 % below the female value at threshold), so the error is small either way.
 */
export const TRIMP_COEFFICIENTS_UNKNOWN: TrimpCoefficients = {
  a: (TRIMP_COEFFICIENTS.male.a + TRIMP_COEFFICIENTS.female.a) / 2,
  b: (TRIMP_COEFFICIENTS.male.b + TRIMP_COEFFICIENTS.female.b) / 2,
};

/** The coefficients for the profile's sex (it picks the curve); the mean of both when unknown. */
export function trimpCoefficients(sex: Sex | null | undefined): TrimpCoefficients {
  return sex === 'male' || sex === 'female' ? TRIMP_COEFFICIENTS[sex] : TRIMP_COEFFICIENTS_UNKNOWN;
}

/**
 * Heart-rate reserve at threshold when no LTHR and HRmax are known: LTHR at about 89 % of HRmax with a resting HR of
 * 60 and an HRmax of 190 is (169 − 60) / 130 ≈ 0.84, rounded to 0.85.
 */
export const DEFAULT_HRR_AT_THRESHOLD = 0.85;

/** TRIMP^exp per minute at a heart-rate reserve `hrr` (0–1). */
export function trimpPerMinute(hrr: number, coefficients: TrimpCoefficients): number {
  const x = Math.min(1, Math.max(0, hrr));
  return x * coefficients.a * Math.exp(coefficients.b * x);
}

/** The heart-rate reserve at threshold: `(LTHR − rest) / (HRmax − rest)`, else `DEFAULT_HRR_AT_THRESHOLD`. */
export function hrrAtThreshold(thresholds: Thresholds): number {
  const { hrMax, lthr } = thresholds;
  const rest = thresholds.hrRest ?? DEFAULT_RESTING_HR;
  if (hrMax === undefined || lthr === undefined || hrMax <= rest || lthr <= rest || lthr > hrMax) {
    return DEFAULT_HRR_AT_THRESHOLD;
  }
  return (lthr - rest) / (hrMax - rest);
}

/**
 * TRIMP^exp: `Σ Δt_min × HRr × a·e^(b·HRr)` with `HRr = (HR − rest) / (HRmax − rest)` clamped to [0, 1]. Each HR
 * sample is held until the next one, and recording gaps count nothing (as in hrTSS). Only without any heart-rate
 * sample in the stream is the average HR over `durationS` used, as an estimate. Needs HRmax; without a resting HR it
 * uses 60 bpm and is an estimate. The intensity factor is the RMS heart-rate reserve relative to the reserve at
 * threshold, so it reads like hrTSS's IF (1.0 is threshold) and feeds the intensity distribution.
 */
export function trimpExp(input: HeartRateInput, thresholds: Thresholds, sex?: Sex | null): SessionLoad | null {
  const { hrMax } = thresholds;
  const rest = thresholds.hrRest ?? DEFAULT_RESTING_HR;
  if (hrMax === undefined || hrMax <= rest) return null;
  const coefficients = trimpCoefficients(sex);
  const hrr = (bpm: number) => Math.min(1, Math.max(0, (bpm - rest) / (hrMax - rest)));
  let isEstimate = thresholds.hrRest === undefined || usesEstimate(thresholds, ['hrMax', 'hrRest']);

  const { stream } = input;
  const recorded = stream?.heartRate;
  let durationS = 0;
  let trimpS = 0;
  let squaresS = 0;
  if (stream && recorded?.some((bpm) => bpm !== null)) {
    for (const span of heldValues(stream.time, recorded, RECORDING_GAP_S)) {
      const dt = span.endS - span.startS;
      const x = hrr(span.value);
      durationS += dt;
      trimpS += dt * trimpPerMinute(x, coefficients);
      squaresS += dt * x * x;
    }
  } else if (input.avgHeartRate !== undefined && input.durationS !== undefined && input.durationS > 0) {
    const x = hrr(input.avgHeartRate);
    durationS = input.durationS;
    trimpS = durationS * trimpPerMinute(x, coefficients);
    squaresS = durationS * x * x;
    isEstimate = true;
  } else {
    return null;
  }
  const rms = durationS > 0 ? Math.sqrt(squaresS / durationS) : 0;
  const intensityFactor = Math.min(MAX_INTENSITY_FACTOR, rms / hrrAtThreshold(thresholds));
  return { load: trimpS / 60, method: 'trimp', intensityFactor, isEstimate };
}

/**
 * A load from a method without heart rate (sRPE, rTSS, sTSS) on the TRIMP^exp scale: the method's intensity factor
 * becomes the heart-rate reserve that hrTSS would read as the same IF (`IF × HRr at threshold`, clamped to [0, 1]),
 * held for the method's own duration (recovered from `load = 100 × h × IF²`, `IF³` for sTSS). One hour at threshold is
 * then the TRIMP^exp of one hour at LTHR (about 175 with the default reserve). The method and estimate flag stay those
 * of the source, so the label still says where the value came from.
 */
export function toTrimpScale(source: SessionLoad, thresholds: Thresholds, sex?: Sex | null): SessionLoad {
  const { intensityFactor } = source;
  if (intensityFactor <= 0) return { ...source, load: 0 };
  const hours = source.load / (LOAD_PER_HOUR_AT_THRESHOLD * intensityFactor ** (source.method === 'stss' ? 3 : 2));
  const hrr = intensityFactor * hrrAtThreshold(thresholds);
  return { ...source, load: hours * 60 * trimpPerMinute(hrr, trimpCoefficients(sex)) };
}
