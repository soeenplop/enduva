import type { ActivitySummary } from '@enduva/api-client';
import { type Day, dayOf } from './time';

/** What the list, the calendar and the totals show of an activity: no notes or descriptions reach the page. */
export type ActivityRow = Pick<
  ActivitySummary,
  | 'id'
  | 'sport'
  | 'subType'
  | 'title'
  | 'startedAt'
  | 'durationS'
  | 'movingTimeS'
  | 'distanceM'
  | 'elevationGainM'
  | 'avgHeartRate'
  | 'avgSpeedMps'
  | 'pace'
  | 'rpe'
  | 'source'
  | 'device'
  | 'createdAt'
>;

export const toRow = (a: ActivitySummary): ActivityRow => ({
  id: a.id,
  sport: a.sport,
  subType: a.subType,
  title: a.title,
  startedAt: a.startedAt,
  durationS: a.durationS,
  movingTimeS: a.movingTimeS,
  distanceM: a.distanceM,
  elevationGainM: a.elevationGainM,
  avgHeartRate: a.avgHeartRate,
  avgSpeedMps: a.avgSpeedMps,
  pace: a.pace,
  rpe: a.rpe,
  source: a.source,
  device: a.device,
  createdAt: a.createdAt,
});

export interface Totals {
  readonly count: number;
  readonly distanceM: number;
  /** Moving time where the device recorded it, else elapsed time. */
  readonly durationS: number;
  readonly elevationGainM: number;
}

/** The sums of `rows` whose start falls on a day in [`from`, `to`) in `timeZone`. Missing values count as 0. */
export function totals(rows: readonly ActivityRow[], from: Day, to: Day, timeZone: string): Totals {
  let count = 0;
  let distanceM = 0;
  let durationS = 0;
  let elevationGainM = 0;
  for (const row of rows) {
    const day = dayOf(row.startedAt, timeZone);
    if (day < from || day >= to) continue;
    count += 1;
    distanceM += row.distanceM ?? 0;
    durationS += row.movingTimeS ?? row.durationS;
    elevationGainM += row.elevationGainM ?? 0;
  }
  return { count, distanceM, durationS, elevationGainM };
}

/** `rows` grouped by the day they started on in `timeZone`, each day's in start order. */
export function byDay(rows: readonly ActivityRow[], timeZone: string): Map<Day, ActivityRow[]> {
  const days = new Map<Day, ActivityRow[]>();
  const sorted = [...rows].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  for (const row of sorted) {
    const day = dayOf(row.startedAt, timeZone);
    days.set(day, [...(days.get(day) ?? []), row]);
  }
  return days;
}

export type ActivitySport = ActivityRow['sport'];
