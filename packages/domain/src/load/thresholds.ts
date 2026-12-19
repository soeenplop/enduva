import { heldValues, RECORDING_GAP_S, valueAt, type ActivityStream, type Column } from '../activity/stream.js';
import type { ThresholdKey, Thresholds } from './methods.js';
import { gradedSpeed } from './rtss.js';
import type { LoadSport } from './session.js';

/** Heart rates outside this range are sensor glitches and are ignored when estimating HRmax. */
export const PLAUSIBLE_HR_BPM = { min: 100, max: 230 } as const;

/** LTHR as a share of the best 20-minute mean HR (Friel's field test). */
export const LTHR_OF_BEST_20_MIN = 0.95;
/** A best 20 minutes below this share of HRmax was not a hard effort and is not used for LTHR. */
export const HARD_EFFORT_OF_HR_MAX = 0.8;
/** LTHR as a share of HRmax when no hard effort is known. */
export const LTHR_OF_HR_MAX = 0.89;
/** Riegel's fatigue exponent. */
export const RIEGEL_EXPONENT = 1.06;
/** Effort lengths in seconds used for threshold pace. */
export const THRESHOLD_PACE_EFFORTS_S: readonly number[] = [1200, 1800, 3600];

/**
 * Highest time-weighted mean of a column over any `windowS` seconds of continuous recording (samples held until the
 * next one, recording gaps break a window). The held values are a step function, so the best window starts or ends
 * at a step; every such window is checked. `null` if no stretch is that long.
 */
export function bestMean(time: readonly number[], column: Column, windowS: number, maxGapS = RECORDING_GAP_S) {
  const spans = heldValues(time, column, maxGapS);
  let best: number | null = null;
  let k = 0;
  while (k < spans.length) {
    // One contiguous stretch: its step times and the integral of the value up to each step.
    const steps = [spans[k]!.startS];
    const integral = [0];
    while (k < spans.length && spans[k]!.startS === steps[steps.length - 1]) {
      const span = spans[k++]!;
      integral.push(integral[integral.length - 1]! + (span.endS - span.startS) * span.value);
      steps.push(span.endS);
    }
    const first = steps[0]!;
    const last = steps[steps.length - 1]!;
    for (const step of steps) {
      for (const from of [step, step - windowS]) {
        if (from < first || from + windowS > last) continue;
        const mean = (valueAt(steps, integral, from + windowS) - valueAt(steps, integral, from)) / windowS;
        best = best === null ? mean : Math.max(best, mean);
      }
    }
  }
  return best;
}

const maxOf = (values: readonly (number | null)[]) =>
  values.reduce<number | null>((best, v) => (v === null || (best !== null && best >= v) ? best : v), null);

/** Age-predicted HRmax (Tanaka, Monahan & Seals 2001): `208 − 0.7 × age`. */
export function tanakaHrMax(ageYears: number): number {
  return 208 - 0.7 * ageYears;
}

export const hrMaxFormulas = [
  'nes',
  'tanaka',
  'robergs',
  'haskell',
  'londeree',
  'miller',
  'wohlfart',
  'observed',
] as const;
export type HrMaxFormula = (typeof hrMaxFormulas)[number];

/** Use completed years at the session date. Measured mode falls back to Nes until a peak is available. */
export function predictedHrMax(age: number, formula: HrMaxFormula = 'nes'): number {
  switch (formula) {
    case 'tanaka':
      return tanakaHrMax(age);
    case 'robergs':
      return 205.8 - 0.685 * age;
    case 'haskell':
      return 220 - age;
    case 'londeree':
      return 206.3 - 0.711 * age;
    case 'miller':
      return 217 - 0.85 * age;
    case 'wohlfart':
      return 203.7 / (1 + Math.exp(0.033 * (age - 104.3)));
    case 'observed':
    case 'nes':
      return 211 - 0.64 * age;
  }
}

/** HRmax: the highest 5-second mean heart rate of the streams, ignoring implausible samples. */
export function observedHrMax(streams: readonly ActivityStream[]): number | null {
  const plausible = (bpm: number | null) =>
    bpm !== null && bpm >= PLAUSIBLE_HR_BPM.min && bpm <= PLAUSIBLE_HR_BPM.max ? bpm : null;
  return maxOf(streams.map((s) => (s.heartRate ? bestMean(s.time, s.heartRate.map(plausible), 5) : null)));
}

/** Resting HR: the mean of available HealthKit daily means (the caller passes the last 30 days). */
export function restingHrFromSamples(samples: readonly number[]): number | null {
  if (samples.length === 0) return null;
  return samples.reduce((sum, bpm) => sum + bpm, 0) / samples.length;
}

/**
 * LTHR from a reference HRmax that the same sessions cannot lower: the user's HRmax, or the higher of the observed
 * and the age-predicted HRmax. 95 % of the best 20-minute mean HR if it reached 80 % of that reference (a hard
 * effort), else 89 % of the reference. Without a reference (no user HRmax, no age) there is no estimate, because an
 * easy-only history would pass a gate it sets itself.
 */
export function estimateLthr(streams: readonly ActivityStream[], referenceHrMax: number | undefined): number | null {
  if (referenceHrMax === undefined) return null;
  const best20 = maxOf(streams.map((s) => (s.heartRate ? bestMean(s.time, s.heartRate, 1200) : null)));
  return best20 !== null && best20 >= HARD_EFFORT_OF_HR_MAX * referenceHrMax
    ? LTHR_OF_BEST_20_MIN * best20
    : LTHR_OF_HR_MAX * referenceHrMax;
}

/** Speed sustainable for one hour, from a best effort over `durationS` with Riegel's formula. */
export function riegelOneHourSpeed(speedMps: number, durationS: number): number {
  return speedMps * (durationS / 3600) ** ((RIEGEL_EXPONENT - 1) / RIEGEL_EXPONENT);
}

/** Highest mean of a per-second series over `windowS` consecutive values. */
function bestRolling(perSecond: readonly number[], windowS: number): number | null {
  if (perSecond.length < windowS) return null;
  let sum = 0;
  let best = 0;
  for (let i = 0; i < perSecond.length; i++) {
    sum += perSecond[i]!;
    if (i >= windowS) sum -= perSecond[i - windowS]!;
    if (i >= windowS - 1) best = Math.max(best, sum / windowS);
  }
  return best;
}

/** Threshold speed: the best 20, 30 and 60-minute graded speeds of runs, scaled to one hour; the highest wins. */
export function estimateThresholdSpeed(runs: readonly ActivityStream[]): number | null {
  const candidates = runs.flatMap((stream) => {
    const graded = gradedSpeed(stream, 'run');
    return THRESHOLD_PACE_EFFORTS_S.map((w) => {
      const best = graded ? bestRolling(graded.perSecond, w) : null;
      return best === null ? null : riegelOneHourSpeed(best, w);
    });
  });
  return maxOf(candidates);
}

/** Critical swim speed from two test swims (Wakayoshi), e.g. 200 m and 400 m: `(d₂ − d₁) / (t₂ − t₁)`. */
export function cssFromTestSwims(d1M: number, t1S: number, d2M: number, t2S: number): number | null {
  return d2M > d1M && t2S > t1S ? (d2M - d1M) / (t2S - t1S) : null;
}

export interface ThresholdHistory {
  readonly ageYears?: number;
  readonly formula?: HrMaxFormula;
  /** HealthKit resting-HR samples of the last 30 days. */
  readonly restingHrSamples?: readonly number[];
  /** Recent sessions with streams, e.g. the last 90 days. */
  readonly sessions?: readonly { readonly sport: LoadSport; readonly stream: ActivityStream }[];
}

/**
 * Auto-estimated thresholds (`user_thresholds.source = auto`). Values the user set win and are not marked; every
 * estimated value is listed in `estimated`, so loads using it are labelled as estimates.
 */
export function estimateThresholds(history: ThresholdHistory, user: Thresholds = {}): Thresholds {
  const sessions = history.sessions ?? [];
  const streamsOf = (...sports: LoadSport[]) => sessions.filter((s) => sports.includes(s.sport)).map((s) => s.stream);
  const estimated: ThresholdKey[] = [];
  const pick = (key: ThresholdKey, auto: () => number | null): number | undefined => {
    if (user[key] !== undefined) return user[key];
    const value = auto();
    if (value === null) return undefined;
    estimated.push(key);
    return value;
  };
  const observed = history.formula === 'observed' ? observedHrMax(sessions.map((s) => s.stream)) : null;
  const predicted = history.ageYears === undefined ? null : predictedHrMax(history.ageYears, history.formula);
  const hrMax = pick('hrMax', () => observed ?? predicted);
  const reference = user.hrMax ?? (predicted === null ? undefined : Math.max(observed ?? 0, predicted));
  const result: Record<ThresholdKey, number | undefined> = {
    hrMax,
    hrRest: pick('hrRest', () => restingHrFromSamples(history.restingHrSamples ?? [])),
    lthr: pick('lthr', () => estimateLthr(streamsOf('run', 'ride'), reference)),
    thresholdSpeedMps: pick('thresholdSpeedMps', () => estimateThresholdSpeed(streamsOf('run'))),
    cssMps: user.cssMps,
  };
  const out: { -readonly [K in keyof Thresholds]: Thresholds[K] } = {};
  for (const [key, value] of Object.entries(result) as [ThresholdKey, number | undefined][]) {
    if (value !== undefined) out[key] = value;
  }
  if (estimated.length > 0) out.estimated = estimated;
  return out;
}
