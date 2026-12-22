import { heldValues, RECORDING_GAP_S, type ActivityStream } from '../activity/stream.js';

/**
 * How a session's load was computed (`activity_load.method`). `trimp` is Banister's TRIMP^exp; the others are the
 * TSS-equivalent methods. Under the TRIMP model the methods without heart rate are converted to its scale (ADR-0006).
 */
export type LoadMethod = 'trimp' | 'hrtss' | 'rtss' | 'stss' | 'srpe_if';

/** Load of one session on the user's model: TSS (one hour at threshold is 100) or TRIMP^exp. */
export interface SessionLoad {
  readonly load: number;
  readonly method: LoadMethod;
  /** Session intensity factor: 1.0 is threshold. */
  readonly intensityFactor: number;
  /** An estimated threshold, the default resting HR or summary data went in (ADR-0006 → Estimates). */
  readonly isEstimate: boolean;
}

/** A user's thresholds (`user_thresholds`). A missing value disables the methods that need it. */
export interface Thresholds {
  readonly hrMax?: number;
  readonly hrRest?: number;
  /** Lactate-threshold heart rate in bpm. */
  readonly lthr?: number;
  /** Running threshold pace, as a speed in m/s. */
  readonly thresholdSpeedMps?: number;
  /** Critical swim speed in m/s. */
  readonly cssMps?: number;
  /** Thresholds that were auto-estimated rather than set by the user; loads using them are estimates. */
  readonly estimated?: readonly ThresholdKey[];
}

export type ThresholdKey = Exclude<keyof Thresholds, 'estimated'>;

/** TSS-equivalent load of one hour at threshold. */
export const LOAD_PER_HOUR_AT_THRESHOLD = 100;

/** Upper limit for an intensity factor; anything above is a sensor or GPS glitch (ADR-0006 → Edge cases). */
export const MAX_INTENSITY_FACTOR = 1.5;

/** Resting heart rate assumed by hrTSS when none is known; the load is then an estimate. */
export const DEFAULT_RESTING_HR = 60;

const SECONDS_PER_HOUR = 3600;

export function clampIntensity(intensityFactor: number): number {
  return Math.min(MAX_INTENSITY_FACTOR, Math.max(0, intensityFactor));
}

/** `100 × h × IF^exponent`: the common scale. The exponent is 2 except for sTSS. */
export function loadFrom(durationS: number, intensityFactor: number, exponent = 2): number {
  return (LOAD_PER_HOUR_AT_THRESHOLD * durationS * intensityFactor ** exponent) / SECONDS_PER_HOUR;
}

/** Whether any of the given thresholds was auto-estimated. */
export function usesEstimate(thresholds: Thresholds, keys: readonly ThresholdKey[]): boolean {
  return keys.some((key) => thresholds.estimated?.includes(key) === true);
}

/** Heart-rate data of a session: a stream, or just the average over `durationS` seconds. */
export interface HeartRateInput {
  readonly stream?: ActivityStream;
  readonly avgHeartRate?: number;
  readonly durationS?: number;
  /** Explicit active time. Elapsed duration alone cannot distinguish a pause from a sensor dropout. */
  readonly movingTimeS?: number;
}

/** A heart rate in bpm held for `seconds`. */
export interface HeldHeartRate {
  readonly bpm: number;
  readonly seconds: number;
}

/**
 * Retain measured intensities. Estimate missing active seconds at the session mean only when the deficit exceeds
 * normal sampling jitter. Without active time, keep the sparse-stream fallback (#707) so a pause in a dense
 * recording never gets filled from elapsed time.
 */
export function heldHeartRate(
  input: HeartRateInput,
): { readonly held: readonly HeldHeartRate[]; readonly usesAverage: boolean } | null {
  const { stream, avgHeartRate, durationS, movingTimeS } = input;
  const recorded = stream?.heartRate ?? [];
  const samples = recorded.filter((bpm) => bpm !== null).length;
  const spans = stream ? heldValues(stream.time, recorded) : [];
  const held = spans.map((span) => ({ bpm: span.value, seconds: span.endS - span.startS }));
  const active = movingTimeS === undefined ? undefined : Math.min(movingTimeS, durationS ?? movingTimeS);
  const sparse = samples < 2 || spans.length < (samples - 1) / 2;
  if (avgHeartRate !== undefined && active !== undefined) {
    const missing = active - held.reduce((sum, span) => sum + span.seconds, 0);
    if (missing > RECORDING_GAP_S || (held.length === 0 && missing > 0)) {
      held.push({ bpm: avgHeartRate, seconds: missing });
      return { held, usesAverage: true };
    }
  } else if (sparse && avgHeartRate !== undefined && durationS !== undefined && durationS > 0) {
    return { held: [{ bpm: avgHeartRate, seconds: durationS }], usesAverage: true };
  }
  return samples === 0 ? null : { held, usesAverage: false };
}

/**
 * hrTSS: each heart-rate sample gives `IF = (HR − HRrest) / (LTHR − HRrest)` (heart-rate reserve relative to LTHR),
 * and the load is `100 × Σ Δt × IF² / 3600`, over the heart rate of `heldHeartRate`. Returns `null` without an LTHR or
 * without heart rate.
 */
export function hrTss(input: HeartRateInput, thresholds: Thresholds): SessionLoad | null {
  const { lthr } = thresholds;
  const rest = thresholds.hrRest ?? DEFAULT_RESTING_HR;
  if (lthr === undefined || lthr <= rest) return null;
  const intensity = (bpm: number) => clampIntensity((bpm - rest) / (lthr - rest));
  const heartRate = heldHeartRate(input);
  if (heartRate === null) return null;
  const isEstimate =
    heartRate.usesAverage || thresholds.hrRest === undefined || usesEstimate(thresholds, ['lthr', 'hrRest']);

  // Seconds and IF²-weighted seconds, summed before scaling so one hour at LTHR is exactly 100.
  let durationS = 0;
  let weightedS = 0;
  for (const { bpm, seconds } of heartRate.held) {
    durationS += seconds;
    weightedS += seconds * intensity(bpm) ** 2;
  }
  const load = loadFrom(weightedS, 1);
  const intensityFactor = durationS > 0 ? Math.sqrt(weightedS / durationS) : 0;
  return { load, method: 'hrtss', intensityFactor, isEstimate };
}

/**
 * sTSS (TrainingPeaks): normalised swim speed is distance over elapsed time including rests, `IF = NSS / CSS`, and
 * `load = 100 × h × IF³`. Returns `null` without a CSS or without distance.
 */
export function sTss(distanceM: number, elapsedS: number, thresholds: Thresholds): SessionLoad | null {
  const { cssMps } = thresholds;
  if (cssMps === undefined || cssMps <= 0 || distanceM <= 0 || elapsedS <= 0) return null;
  const intensityFactor = clampIntensity(distanceM / elapsedS / cssMps);
  return {
    load: loadFrom(elapsedS, intensityFactor, 3),
    method: 'stss',
    intensityFactor,
    isEstimate: usesEstimate(thresholds, ['cssMps']),
  };
}

/** Session RPE (CR10) at which the intensity factor is 1.0: a one-hour maximal effort, rated afterwards. */
export const THRESHOLD_RPE = 8;

/**
 * Maps session RPE (Foster's CR10, rated about 30 minutes after the session) to an intensity factor:
 * `0.5 + RPE / 16`, so RPE 8 is threshold and RPE 5 ("hard") is 0.81 (ADR-0006).
 */
export function rpeIntensityFactor(rpe: number): number {
  return 0.5 + rpe / (2 * THRESHOLD_RPE);
}

/**
 * Load from session RPE on the common scale: `100 × h × IF²` with `IF = rpeIntensityFactor(rpe)`, instead of raw
 * RPE × minutes. Returns `null` when the RPE is outside `(0, 10]` or no time passed.
 */
export function srpeLoad(durationS: number, rpe: number): SessionLoad | null {
  if (!(rpe > 0 && rpe <= 10) || durationS <= 0) return null;
  const intensityFactor = rpeIntensityFactor(rpe);
  return { load: loadFrom(durationS, intensityFactor), method: 'srpe_if', intensityFactor, isEstimate: false };
}
