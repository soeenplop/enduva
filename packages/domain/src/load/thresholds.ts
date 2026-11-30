import { heldValues, RECORDING_GAP_S, type ActivityStream, type Column } from '../activity/stream.js';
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
 * next one, recording gaps break a window). Windows start at a sample. `null` if no stretch is that long.
 */
export function bestMean(time: readonly number[], column: Column, windowS: number, maxGapS = RECORDING_GAP_S) {
  const spans = heldValues(time, column, maxGapS);
  let best: number | null = null;
  let j = 0;
  let duration = 0;
  let sum = 0;
  for (let i = 0; i < spans.length; i++) {
    if (j < i) [j, duration, sum] = [i, 0, 0];
    // Extend over contiguous spans until the window is full.
    while (j < spans.length && duration < windowS && (j === i || spans[j]!.startS === spans[j - 1]!.endS)) {
      const span = spans[j++]!;
      duration += span.endS - span.startS;
      sum += (span.endS - span.startS) * span.value;
    }
    if (duration >= windowS) {
      const mean = (sum - (duration - windowS) * spans[j - 1]!.value) / windowS;
      best = best === null ? mean : Math.max(best, mean);
    }
    const first = spans[i]!;
    duration -= first.endS - first.startS;
    sum -= (first.endS - first.startS) * first.value;
  }
  return best;
}

const maxOf = (values: readonly (number | null)[]) =>
  values.reduce<number | null>((best, v) => (v === null || (best !== null && best >= v) ? best : v), null);

/** Age-predicted HRmax (Tanaka, Monahan & Seals 2001): `208 − 0.7 × age`. */
export function tanakaHrMax(ageYears: number): number {
  return 208 - 0.7 * ageYears;
}

/** HRmax: the highest 5-second mean heart rate of the streams, ignoring implausible samples. */
export function observedHrMax(streams: readonly ActivityStream[]): number | null {
  const plausible = (bpm: number | null) =>
    bpm !== null && bpm >= PLAUSIBLE_HR_BPM.min && bpm <= PLAUSIBLE_HR_BPM.max ? bpm : null;
  return maxOf(streams.map((s) => (s.heartRate ? bestMean(s.time, s.heartRate.map(plausible), 5) : null)));
}

/** Resting HR: the median of HealthKit resting-HR samples (the caller passes the last 30 days). */
export function restingHrFromSamples(samples: readonly number[]): number | null {
  if (samples.length === 0) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** LTHR: 95 % of the best 20-minute mean HR if that was a hard effort, else 89 % of HRmax. */
export function estimateLthr(streams: readonly ActivityStream[], hrMax?: number): number | null {
  const best20 = maxOf(streams.map((s) => (s.heartRate ? bestMean(s.time, s.heartRate, 1200) : null)));
  if (best20 !== null && (hrMax === undefined || best20 >= HARD_EFFORT_OF_HR_MAX * hrMax)) {
    return LTHR_OF_BEST_20_MIN * best20;
  }
  return hrMax === undefined ? null : LTHR_OF_HR_MAX * hrMax;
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
  const hrMax = pick('hrMax', () => {
    const observed = observedHrMax(sessions.map((s) => s.stream));
    return observed ?? (history.ageYears === undefined ? null : tanakaHrMax(history.ageYears));
  });
  const result: Record<ThresholdKey, number | undefined> = {
    hrMax,
    hrRest: pick('hrRest', () => restingHrFromSamples(history.restingHrSamples ?? [])),
    lthr: pick('lthr', () => estimateLthr(streamsOf('run', 'ride'), hrMax)),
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
