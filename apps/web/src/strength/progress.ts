import { addDays, dayOf } from '../activities/time';
import type { ExerciseProgressSession } from '@enduva/api-client';

// Geometry of the exercise progress charts (task 2.10): sessions placed by date, one niced axis from 0.

export interface Box {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export type ProgressMetric = 'estOneRepMaxKg' | 'volumeKg';

export interface ProgressPoint {
  readonly x: number;
  readonly y: number;
  readonly value: number;
  readonly session: ExerciseProgressSession;
}

export interface ProgressChart {
  readonly points: readonly ProgressPoint[];
  /** The line through the points (`M…L…`), empty without points. */
  readonly path: string;
  readonly max: number;
  /** The y of the axis floor (0). */
  readonly baseY: number;
}

/** The niced upper bound for an axis: 1, 2, 2.5 or 5 times a power of ten. */
export function nice(value: number): number {
  if (value <= 0) return 10;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find((s) => s * power >= value) ?? 10;
  return step * power;
}

const round = (n: number) => Number(n.toFixed(1));

/**
 * The sessions with a value for `metric`, placed by start time across the plot (a single one in the middle), on an
 * axis from 0 to the niced maximum. Sessions without a value (e.g. no 1RM estimate) are left out.
 */
export function progressChart(
  sessions: readonly ExerciseProgressSession[],
  metric: ProgressMetric,
  box: Box,
): ProgressChart {
  const valued = sessions.flatMap((session) => {
    const value = session[metric];
    return value === null || (metric === 'volumeKg' && value === 0) ? [] : [{ session, value }];
  });
  const plotW = box.width - box.left - box.right;
  const plotH = box.height - box.top - box.bottom;
  const times = valued.map(({ session }) => Date.parse(session.startedAt));
  const first = Math.min(...times);
  const span = Math.max(...times) - first;
  const max = nice(Math.max(0, ...valued.map(({ value }) => value)));
  const points = valued.map(({ session, value }, i) => ({
    x: round(box.left + (span === 0 ? plotW / 2 : ((times[i]! - first) / span) * plotW)),
    y: round(box.top + ((max - value) / max) * plotH),
    value,
    session,
  }));
  return {
    points,
    path: points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' '),
    max,
    baseY: box.top + plotH,
  };
}

/** The last session anchors the range. Count local calendar days across midnight and DST. */
export function sessionsInRange(sessions: ExerciseProgressSession[], days: number, timeZone: string) {
  if (days === 0 || sessions.length === 0) return sessions;
  const dates = sessions.map((s) => dayOf(s.startedAt, timeZone));
  const end = dates.reduce((latest, date) => (date > latest ? date : latest));
  const from = addDays(end, 1 - days);
  return sessions.filter((_, index) => dates[index]! >= from);
}
