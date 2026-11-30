import { ELEVATION_SMOOTHING, smoothAltitude } from '../activity/elevation.js';
import { MOVING_SPEED_THRESHOLD_MPS, movingIntervals } from '../activity/moving-time.js';
import { cumulativeDistance, type ActivityStream, type EnduranceSport } from '../activity/stream.js';
import { clampIntensity, loadFrom, usesEstimate, type SessionLoad, type Thresholds } from './methods.js';

/** Grades beyond this are clamped: the range Minetti et al. (2002) measured. */
export const MAX_GRADE = 0.45;

/** Width of the rolling mean before the fourth-power mean, as in normalised power. */
export const NORMALISED_WINDOW_S = 30;

/** Distance below which an interval's grade is taken as 0, so altitude noise while barely moving adds nothing. */
const MIN_GRADE_DISTANCE_M = 1;

/** Energy cost of running in J/(kg·m) at a grade (rise over run), Minetti et al. (2002). */
export function runningCost(grade: number): number {
  const i = Math.min(MAX_GRADE, Math.max(-MAX_GRADE, grade));
  return 155.4 * i ** 5 - 30.4 * i ** 4 - 43.3 * i ** 3 + 46.3 * i ** 2 + 19.5 * i + 3.6;
}

/** Factor that turns speed at a grade into the flat speed with the same energy cost. */
export function gradeFactor(grade: number): number {
  return runningCost(grade) / runningCost(0);
}

/** Moving time and its graded speed, one value per second of moving time. */
export interface GradedSpeed {
  readonly movingS: number;
  readonly perSecond: readonly number[];
}

/**
 * Grade-adjusted speed over the moving intervals of a stream, resampled to one value per second of moving time
 * (pauses removed): each value is the time-weighted mean over its second. A trailing partial second is left out.
 * Returns `null` without distance.
 */
export function gradedSpeed(stream: ActivityStream, sport: EnduranceSport): GradedSpeed | null {
  const distance = cumulativeDistance(stream);
  if (!distance) return null;
  const altitude = smoothAltitude(stream, ELEVATION_SMOOTHING.gps.windowS);
  const moving = movingIntervals(stream, { minSpeedMps: MOVING_SPEED_THRESHOLD_MPS[sport] });
  const perSecond: number[] = [];
  let movingS = 0;
  // Graded distance of the current one-second bin of moving time. Each interval adds its speed times its overlap
  // with the bin, so a bin is the time-weighted mean of every interval inside it, whatever the sample spacing.
  let bin = 0;
  moving.forEach((isMoving, i) => {
    if (!isMoving) return;
    const dt = stream.time[i + 1]! - stream.time[i]!;
    const dd = distance[i + 1]! - distance[i]!;
    const grade = altitude && dd >= MIN_GRADE_DISTANCE_M ? (altitude[i + 1]! - altitude[i]!) / dd : 0;
    const speed = (dd / dt) * gradeFactor(grade);
    const end = movingS + dt;
    while (movingS < end) {
      const binEnd = Math.floor(movingS) + 1;
      const next = Math.min(end, binEnd);
      bin += speed * (next - movingS);
      if (next === binEnd) {
        perSecond.push(bin);
        bin = 0;
      }
      movingS = next;
    }
  });
  return { movingS, perSecond };
}

/** 30 s rolling mean, then the fourth-power mean. Under 30 values, the plain mean. */
export function normalisedSpeed(perSecond: readonly number[]): number {
  const n = perSecond.length;
  if (n === 0) return 0;
  if (n < NORMALISED_WINDOW_S) return perSecond.reduce((a, b) => a + b, 0) / n;
  let window = 0;
  let sum4 = 0;
  for (let i = 0; i < n; i++) {
    window += perSecond[i]!;
    if (i >= NORMALISED_WINDOW_S) window -= perSecond[i - NORMALISED_WINDOW_S]!;
    if (i >= NORMALISED_WINDOW_S - 1) sum4 += (window / NORMALISED_WINDOW_S) ** 4;
  }
  return (sum4 / (n - NORMALISED_WINDOW_S + 1)) ** 0.25;
}

/** Running or hiking data for rTSS: a stream, or just distance over moving time. */
export interface PaceInput {
  readonly sport: EnduranceSport;
  readonly stream?: ActivityStream;
  readonly distanceM?: number;
  readonly movingTimeS?: number;
}

/**
 * rTSS (TrainingPeaks): `IF = normalised graded speed / threshold speed`, `load = 100 × moving h × IF²`. Without a
 * stream, average speed over moving time is used without grade, and the value is an estimate. Returns `null`
 * without a threshold pace or without distance.
 */
export function rTss(input: PaceInput, thresholds: Thresholds): SessionLoad | null {
  const threshold = thresholds.thresholdSpeedMps;
  if (threshold === undefined || threshold <= 0) return null;
  let isEstimate = usesEstimate(thresholds, ['thresholdSpeedMps']);
  let speed: number;
  let movingS: number;
  const graded = input.stream ? gradedSpeed(input.stream, input.sport) : null;
  if (graded && graded.movingS > 0) {
    speed = normalisedSpeed(graded.perSecond);
    movingS = graded.movingS;
  } else if (input.distanceM !== undefined && input.movingTimeS !== undefined && input.movingTimeS > 0) {
    speed = input.distanceM / input.movingTimeS;
    movingS = input.movingTimeS;
    isEstimate = true;
  } else {
    return null;
  }
  if (!(speed > 0)) return null;
  const intensityFactor = clampIntensity(speed / threshold);
  return { load: loadFrom(movingS, intensityFactor), method: 'rtss', intensityFactor, isEstimate };
}
