// The recent-endurance block of an AI context (#520): the endurance activities shortly before a point in time, as
// aggregates (how long before, sport, duration, distance, load), so a strength analysis can account for fatigue, e.g. a
// long run the day before leg day. No titles, notes, times of day or routes.
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { round } from './round.js';

/** Days of endurance activities. */
export const RECENT_ENDURANCE_DAYS = 7;
/** Most activities. */
export const RECENT_ENDURANCE_MAX = 10;

type N = number | null;

export interface RecentEnduranceSession {
  /** Hours from the activity's start to `before`. */
  readonly hoursBefore: number;
  readonly sport: string;
  readonly durationMin: N;
  readonly distanceKm: N;
  readonly avgHeartRate: N;
  readonly load: N;
}

/** The live activities of the last `days` (default `RECENT_ENDURANCE_DAYS`) before `before`, newest first. */
export async function recentEndurance(
  tx: Transaction,
  scope: { readonly before: string; readonly days?: number | undefined },
): Promise<RecentEnduranceSession[] | undefined> {
  const before = sql`${scope.before}::timestamptz`;
  const { rows } = await tx.execute<{
    hours_before: number;
    sport: string;
    duration_s: N;
    distance_m: N;
    avg_heart_rate: N;
    load: N;
  }>(
    sql`select extract(epoch from (${before} - a.started_at))::float8 / 3600 as hours_before, a.sport,
               coalesce(a.moving_time_s, a.duration_s)::float8 as duration_s, a.distance_m::float8 as distance_m,
               a.avg_heart_rate::float8 as avg_heart_rate, l.load_value::float8 as load
        from app.activities a left join app.activity_load l on l.activity_id = a.id
        where a.deleted_at is null and a.started_at < ${before}
          and a.started_at >= ${before} - make_interval(days => ${scope.days ?? RECENT_ENDURANCE_DAYS})
        order by a.started_at desc, a.id limit ${RECENT_ENDURANCE_MAX}`,
  );
  if (rows.length === 0) return undefined;
  return rows.map((row) => ({
    hoursBefore: Math.round(row.hours_before),
    sport: row.sport,
    durationMin: round(row.duration_s === null ? null : row.duration_s / 60, 0),
    distanceKm: round(row.distance_m === null ? null : row.distance_m / 1000, 1),
    avgHeartRate: round(row.avg_heart_rate, 0),
    load: round(row.load, 1),
  }));
}
