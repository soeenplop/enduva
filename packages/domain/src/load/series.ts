import type { LoadMethod } from './methods.js';
import type { LoadSport } from './session.js';

/** Time constant of fitness (chronic training load) in days. */
export const CTL_DAYS = 42;
/** Time constant of fatigue (acute training load) in days. */
export const ATL_DAYS = 7;

/** A session's load on its local calendar day (`YYYY-MM-DD`, the date of the session start). */
export interface DatedLoad {
  readonly date: string;
  readonly load: number;
  readonly method: LoadMethod;
  readonly sport: LoadSport;
  readonly isEstimate: boolean;
}

/** One row of `daily_training_load`. */
export interface DailyLoad {
  readonly date: string;
  /** Sum of the day's session loads. */
  readonly load: number;
  readonly ctl: number;
  readonly atl: number;
  /** Form going into the day: yesterday's CTL minus yesterday's ATL. */
  readonly tsb: number;
}

const DAY_MS = 86_400_000;

function dayNumber(date: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const day = match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / DAY_MS : Number.NaN;
  if (!match || new Date(day * DAY_MS).toISOString().slice(0, 10) !== date) {
    throw new RangeError(`Not a calendar date (YYYY-MM-DD): ${date}`);
  }
  return day;
}

function dateOf(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/**
 * EWMA smoothing factor for a time constant in days: `1/τ`, the convention of TrainingPeaks and HealthFit (#699). The
 * exponential `1 − e^(−1/τ)` of Banister's impulse-response model is about 1 % lower for CTL and 7 % lower for ATL.
 */
export function decayFactor(days: number): number {
  return 1 / days;
}

export interface SeriesOptions {
  /** First day of the series; defaults to the earliest session. */
  readonly from?: string;
  /** Last day of the series, inclusive. */
  readonly to: string;
  /** CTL and ATL at the end of the day before `from`; defaults to 0. */
  readonly seed?: { readonly ctl: number; readonly atl: number };
}

/**
 * Daily load with CTL (42-day EWMA), ATL (7-day EWMA) and TSB for every day from `from` to `to` (ADR-0006). Days
 * without sessions have load 0. Sessions outside the range are ignored.
 */
export function dailyLoadSeries(sessions: readonly DatedLoad[], options: SeriesOptions): DailyLoad[] {
  const perDay = new Map<number, number>();
  for (const s of sessions) perDay.set(dayNumber(s.date), (perDay.get(dayNumber(s.date)) ?? 0) + s.load);
  const first = options.from === undefined ? Math.min(...perDay.keys()) : dayNumber(options.from);
  const last = dayNumber(options.to);
  if (!Number.isFinite(first)) return [];
  const kCtl = decayFactor(CTL_DAYS);
  const kAtl = decayFactor(ATL_DAYS);
  let ctl = options.seed?.ctl ?? 0;
  let atl = options.seed?.atl ?? 0;
  const out: DailyLoad[] = [];
  for (let day = first; day <= last; day++) {
    const load = perDay.get(day) ?? 0;
    const tsb = ctl - atl;
    ctl += kCtl * (load - ctl);
    atl += kAtl * (load - atl);
    out.push({ date: dateOf(day), load, ctl, atl, tsb });
  }
  return out;
}

export interface LoadBreakdown {
  readonly total: number;
  /** Part of the total that is an estimate. */
  readonly estimated: number;
  readonly sessions: number;
  readonly byMethod: Partial<Record<LoadMethod, number>>;
  readonly bySport: Partial<Record<LoadSport, number>>;
}

/** Total load from `from` to `to` (inclusive), split by method and sport, e.g. for a weekly summary. */
export function loadBreakdown(sessions: readonly DatedLoad[], from: string, to: string): LoadBreakdown {
  const lo = dayNumber(from);
  const hi = dayNumber(to);
  let total = 0;
  let estimated = 0;
  let count = 0;
  const byMethod: Partial<Record<LoadMethod, number>> = {};
  const bySport: Partial<Record<LoadSport, number>> = {};
  for (const s of sessions) {
    const day = dayNumber(s.date);
    if (day < lo || day > hi) continue;
    total += s.load;
    if (s.isEstimate) estimated += s.load;
    count++;
    byMethod[s.method] = (byMethod[s.method] ?? 0) + s.load;
    bySport[s.sport] = (bySport[s.sport] ?? 0) + s.load;
  }
  return { total, estimated, sessions: count, byMethod, bySport };
}
