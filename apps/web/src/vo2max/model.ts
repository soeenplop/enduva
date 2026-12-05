import type { Vo2maxDay } from '@enduva/api-client';
import { type Day, dayDate } from '../activities/time';
import type { Box } from '../training-load/model';

// Data shaping for the VO2max trend (task 1.13c): the points and line in SVG coordinates. Pure, unit-tested.

export interface Vo2maxPoint {
  readonly date: Day;
  readonly value: number;
  readonly estimate: boolean;
  readonly x: number;
  readonly y: number;
}

export interface Vo2maxChart {
  readonly points: readonly Vo2maxPoint[];
  /** One line through every point, oldest first. */
  readonly path: string;
  readonly yTicks: readonly { readonly y: number; readonly value: number }[];
}

/**
 * The days within `[from, to]` placed by date. The y axis spans the values with a little room, on multiples of 5 and
 * an even number of steps, so the middle tick is a multiple of 5 too.
 */
export function vo2maxChart(days: readonly Vo2maxDay[], from: Day, to: Day, box: Box): Vo2maxChart {
  const inRange = days.filter((d) => d.date >= from && d.date <= to);
  const plotW = box.width - box.left - box.right;
  const plotH = box.height - box.top - box.bottom;
  const offset = (date: Day) => (dayDate(date).getTime() - dayDate(from).getTime()) / 86_400_000;
  const span = Math.max(1, offset(to));
  const values = inRange.map((d) => d.value);
  const lo = Math.floor((Math.min(...values, 100) - 1) / 5) * 5;
  let hi = Math.ceil((Math.max(...values, 0) + 1) / 5) * 5;
  if ((hi - lo) % 10 !== 0) hi += 5;
  const round = (n: number) => Number(n.toFixed(1));
  const yOf = (value: number) => round(box.top + ((hi - value) / (hi - lo)) * plotH);
  const points = inRange.map((d) => ({
    date: d.date,
    value: d.value,
    estimate: d.source === 'estimate',
    x: round(box.left + (offset(d.date) / span) * plotW),
    y: yOf(d.value),
  }));
  return {
    points,
    path: points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' '),
    yTicks: [hi, (hi + lo) / 2, lo].map((value) => ({ y: yOf(value), value })),
  };
}
