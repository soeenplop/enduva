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
}

/**
 * hrTSS: each heart-rate sample gives `IF = (HR − HRrest) / (LTHR − HRrest)` (heart-rate reserve relative to LTHR),
 * and the load is `100 × Σ Δt × IF² / 3600`. Samples are held until the next one, and recording gaps count nothing.
 * Only without any heart-rate sample in the stream is the average HR over `durationS` used, as an estimate; a stream
 * whose samples are all separated by recording gaps scores 0. Returns `null` without an LTHR or without heart rate.
 */
export function hrTss(input: HeartRateInput, thresholds: Thresholds): SessionLoad | null {
  const { lthr } = thresholds;
  const rest = thresholds.hrRest ?? DEFAULT_RESTING_HR;
  if (lthr === undefined || lthr <= rest) return null;
  const intensity = (bpm: number) => clampIntensity((bpm - rest) / (lthr - rest));
  let isEstimate = thresholds.hrRest === undefined || usesEstimate(thresholds, ['lthr', 'hrRest']);

  const { stream } = input;
  const recorded = stream?.heartRate;
  // Seconds and IF²-weighted seconds, summed before scaling so one hour at LTHR is exactly 100.
  let durationS = 0;
  let weightedS = 0;
  if (stream && recorded?.some((bpm) => bpm !== null)) {
    for (const span of heldValues(stream.time, recorded, RECORDING_GAP_S)) {
      const dt = span.endS - span.startS;
      durationS += dt;
      weightedS += dt * intensity(span.value) ** 2;
    }
  } else if (input.avgHeartRate !== undefined && input.durationS !== undefined && input.durationS > 0) {
    durationS = input.durationS;
    weightedS = durationS * intensity(input.avgHeartRate) ** 2;
    isEstimate = true;
  } else {
    return null;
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
