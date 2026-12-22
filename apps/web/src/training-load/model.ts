import { decayFactor, CTL_DAYS, ATL_DAYS } from '@enduva/domain';
import type { ThresholdKey, TrainingLoad } from '@enduva/api-client';
import { addDays, type Day, dayDate, daysBetween, weekStart } from '../activities/time';

// Data shaping for the training-load section (task 1.12c, ADR-0006): the range picker, the weekly load bars and the
// CTL/ATL/TSB lines in SVG coordinates. Pure functions, unit-tested.

export type LoadDay = TrainingLoad['days'][number];

/** The series of the range, whether a recompute is queued, and which of today's thresholds are estimates. */
export interface LoadView extends TrainingLoad {
  readonly estimated: ThresholdKey[];
  /** False when no threshold is known on today's date (neither user-set nor estimated). */
  readonly hasThresholds?: boolean;
}

export const ranges = ['7d', '30d', '6w', '90d', '1y'] as const;
export type LoadRange = (typeof ranges)[number];

const rangeDays: Record<LoadRange, number> = { '7d': 7, '30d': 30, '90d': 90, '6w': 42, '1y': 365 };

/** The days `[from, to]` (both inclusive, as the API takes them) that end today. */
export function rangeOf(range: LoadRange, today: Day): { from: Day; to: Day } {
  return { from: addDays(today, 1 - rangeDays[range]), to: today };
}

export interface WeekLoad {
  /** The Monday of the ISO week. */
  readonly week: Day;
  readonly load: number;
}

/**
 * The load summed per ISO week, every week from the one `from` is in to the one `to` is in, oldest first. Days the API
 * leaves out (before the first session) count as 0, as do days outside `[from, to]`.
 */
export function weeklyLoad(days: readonly LoadDay[], from: Day, to: Day): WeekLoad[] {
  const sums = new Map<Day, number>();
  for (const day of days) {
    if (day.date < from || day.date > to) continue;
    const week = weekStart(day.date);
    sums.set(week, (sums.get(week) ?? 0) + day.load);
  }
  return daysBetween(weekStart(from), addDays(weekStart(to), 1))
    .filter((_, i) => i % 7 === 0)
    .map((week) => ({ week, load: sums.get(week) ?? 0 }));
}

export interface Box {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export type Metric = 'ctl' | 'atl' | 'tsb';
export const metrics: readonly Metric[] = ['ctl', 'atl', 'tsb'];

export interface LoadLines {
  readonly paths: Record<Metric, string>;
  /** The y of each axis tick, with its value. */
  readonly yTicks: readonly { readonly y: number; readonly value: number }[];
  /** The y of the zero line (TSB below 0 means fatigue outweighs fitness). */
  readonly zeroY: number;
  readonly xOf: (date: Day) => number;
}

/** The niced upper bound for an axis: 1, 2, 2.5 or 5 times a power of ten. */
function nice(value: number): number {
  if (value <= 0) return 10;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find((s) => s * power >= value) ?? 10;
  return step * power;
}

/** The CTL, ATL and TSB lines of `days` on one shared axis, placed by date within `[from, to]`. */
export function loadLines(days: readonly LoadDay[], from: Day, to: Day, box: Box): LoadLines {
  const plotW = box.width - box.left - box.right;
  const plotH = box.height - box.top - box.bottom;
  const offset = (date: Day) => (dayDate(date).getTime() - dayDate(from).getTime()) / 86_400_000;
  const span = Math.max(1, offset(to));
  const xOf = (date: Day) => Number((box.left + (offset(date) / span) * plotW).toFixed(1));
  const values = days.flatMap((d) => [d.ctl, d.atl, d.tsb]);
  const max = nice(Math.max(0, ...values));
  const lowest = Math.min(0, ...values);
  const min = lowest < 0 ? -nice(-lowest) : 0;
  const yOf = (value: number) => Number((box.top + ((max - value) / (max - min)) * plotH).toFixed(1));
  const path = (metric: Metric) =>
    days.map((d, i) => `${i === 0 ? 'M' : 'L'}${xOf(d.date)} ${yOf(d[metric])}`).join(' ');
  const tickValues = min < 0 ? [max, 0, min] : [max, max / 2, 0];
  return {
    paths: { ctl: path('ctl'), atl: path('atl'), tsb: path('tsb') },
    yTicks: tickValues.map((value) => ({ y: yOf(value), value })),
    zeroY: yOf(0),
    xOf,
  };
}

/** Future points are display-only and never enter weekly totals. */
export function loadForecast(view: LoadView, today: Day, overrides: ReadonlyMap<Day, number> = new Map()): LoadDay[] {
  const last = view.days.at(-1);
  if (view.pending || !last || last.date !== today) return [];
  let { ctl, atl } = last;
  return Array.from({ length: 14 }, (_, index) => {
    const tsb = ctl - atl;
    const date = addDays(today, index + 1);
    const load = overrides.get(date) ?? view.plannedLoads?.find((day) => day.date === date)?.load ?? 0;
    ctl = ctl * (1 - decayFactor(CTL_DAYS)) + load * decayFactor(CTL_DAYS);
    atl = atl * (1 - decayFactor(ATL_DAYS)) + load * decayFactor(ATL_DAYS);
    return { date, load, ctl, atl, tsb };
  });
}

/** Space integer labels across the complete plot, including each outer form band. */
export function formAxis(days: readonly LoadDay[], fresh: number, fatigued: number) {
  const values = days.flatMap((day) => [day.ctl, day.atl, day.tsb]);
  const low = Math.min(fatigued - 5, ...values);
  const high = Math.max(fresh + 5, ...values);
  const step = Math.ceil(nice((high - low) / 5));
  const min = Math.floor(low / step) * step;
  const max = Math.ceil(high / step) * step;
  return { min, max, ticks: Array.from({ length: 1 + (max - min) / step }, (_, i) => min + i * step) };
}
