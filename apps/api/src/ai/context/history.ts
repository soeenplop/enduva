// History blocks of an AI context (#518): the user's endurance activities before a point in time, as aggregates only
// (no titles, notes, start times or routes). Not tied to one activity: `before` is a session's start for the activity
// analysis, or now for an overall analysis (#520); `sport` narrows to one sport or is left out for all.
import type { Transaction } from '@enduva/db';
import { STANDARD_EFFORT_DISTANCES } from '@enduva/domain';
import { type SQL, sql } from 'drizzle-orm';

import { round } from './round.js';

/** Weeks of weekly volume. */
export const HISTORY_WEEKS = 8;
/** A comparable session's distance is within this fraction of the reference distance. */
export const COMPARABLE_DISTANCE_TOLERANCE = 0.2;
/** Comparable sessions are looked for this far back. */
export const COMPARABLE_DAYS = 180;
/** Most comparable sessions. */
export const COMPARABLE_MAX = 5;

type N = number | null;

export interface HistoryScope {
  /** Only activities that started before this instant (ISO 8601). */
  readonly before: string;
  /** One sport (`activities.sport`), or all. */
  readonly sport?: string | undefined;
}

export interface HistoryWeek {
  /** 0: the 7 days before `before`, 1: the 7 days before those, … */
  readonly weeksAgo: number;
  readonly sessions: number;
  readonly distanceKm: number;
  readonly movingHours: number;
  readonly load: number;
  /** Mean metres per heartbeat of the week's sessions with speed and heart rate: higher is more efficient. */
  readonly metresPerBeat: N;
}

export interface ComparableSession {
  readonly daysAgo: number;
  readonly distanceM: N;
  readonly movingTimeS: N;
  readonly avgSpeedMps: N;
  readonly avgHeartRate: N;
  readonly elevationGainM: N;
  readonly load: N;
}

export interface PersonalRecord {
  readonly distanceM: number;
  /** The best time over the distance, in seconds. */
  readonly seconds: number;
  readonly daysAgo: number;
}

const scoped = (scope: HistoryScope, from: SQL) =>
  sql`a.deleted_at is null and a.started_at < ${scope.before}::timestamptz and a.started_at >= ${from}
      ${scope.sport === undefined ? sql`` : sql`and a.sport = ${scope.sport}`}`;

/**
 * Volume per week for the last `HISTORY_WEEKS` weeks, oldest last. Undefined if there was no session at all, so a new
 * user's context doesn't carry a block of zeros.
 */
export async function weeklyHistory(tx: Transaction, scope: HistoryScope): Promise<HistoryWeek[] | undefined> {
  const from = sql`${scope.before}::timestamptz - make_interval(weeks => ${HISTORY_WEEKS})`;
  const { rows } = await tx.execute<{
    weeks_ago: number;
    sessions: number;
    distance_m: number;
    moving_s: number;
    load: number;
    metres_per_beat: N;
  }>(
    sql`select floor(extract(epoch from (${scope.before}::timestamptz - a.started_at)) / 604800)::int as weeks_ago,
               count(*)::int as sessions, coalesce(sum(a.distance_m), 0)::float8 as distance_m,
               coalesce(sum(coalesce(a.moving_time_s, a.duration_s)), 0)::float8 as moving_s,
               coalesce(sum(l.load_value), 0)::float8 as load,
               avg(a.avg_speed_mps * 60 / a.avg_heart_rate) filter (where a.avg_speed_mps > 0 and a.avg_heart_rate > 0)::float8
                 as metres_per_beat
        from app.activities a left join app.activity_load l on l.activity_id = a.id
        where ${scoped(scope, from)}
        group by 1`,
  );
  if (rows.length === 0) return undefined;
  const byWeek = new Map(rows.map((row) => [row.weeks_ago, row]));
  return Array.from({ length: HISTORY_WEEKS }, (_, weeksAgo) => {
    const row = byWeek.get(weeksAgo);
    return {
      weeksAgo,
      sessions: row?.sessions ?? 0,
      distanceKm: round((row?.distance_m ?? 0) / 1000, 1)!,
      movingHours: round((row?.moving_s ?? 0) / 3600, 1)!,
      load: round(row?.load ?? 0, 0)!,
      metresPerBeat: round(row?.metres_per_beat, 2),
    };
  });
}

/** The latest sessions of `scope.sport` within ±20 % of `distanceM` in the last `COMPARABLE_DAYS` days, newest first. */
export async function comparableSessions(
  tx: Transaction,
  scope: HistoryScope & { readonly distanceM: number },
): Promise<ComparableSession[] | undefined> {
  if (!(scope.distanceM > 0)) return undefined;
  const from = sql`${scope.before}::timestamptz - make_interval(days => ${COMPARABLE_DAYS})`;
  const { rows } = await tx.execute<{
    days_ago: number;
    distance_m: N;
    moving_time_s: N;
    avg_speed_mps: N;
    avg_heart_rate: N;
    elevation_gain_m: N;
    load: N;
  }>(
    sql`select floor(extract(epoch from (${scope.before}::timestamptz - a.started_at)) / 86400)::int as days_ago,
               a.distance_m, a.moving_time_s, a.avg_speed_mps, a.avg_heart_rate, a.elevation_gain_m,
               l.load_value::float8 as load
        from app.activities a left join app.activity_load l on l.activity_id = a.id
        where ${scoped(scope, from)}
          and a.distance_m between ${scope.distanceM * (1 - COMPARABLE_DISTANCE_TOLERANCE)}
                               and ${scope.distanceM * (1 + COMPARABLE_DISTANCE_TOLERANCE)}
        order by a.started_at desc, a.id limit ${COMPARABLE_MAX}`,
  );
  if (rows.length === 0) return undefined;
  return rows.map((row) => ({
    daysAgo: row.days_ago,
    distanceM: round(row.distance_m, 0),
    movingTimeS: round(row.moving_time_s, 0),
    avgSpeedMps: round(row.avg_speed_mps, 2),
    avgHeartRate: round(row.avg_heart_rate, 0),
    elevationGainM: round(row.elevation_gain_m, 0),
    load: round(row.load, 1),
  }));
}

/**
 * The best time over each of the sport's standard distances before `before`, from the stored stream best efforts.
 * One index lookup per distance in `activity_best_efforts` (#525), walking the user's efforts over that distance from
 * the fastest until one belongs to a live activity that started before `before`, so it doesn't grow with the history.
 */
export async function personalRecords(
  tx: Transaction,
  scope: HistoryScope & { readonly sport: string },
): Promise<PersonalRecord[] | undefined> {
  const distances = (STANDARD_EFFORT_DISTANCES[scope.sport as keyof typeof STANDARD_EFFORT_DISTANCES] ?? []).map(
    (d) => d.distanceM,
  );
  if (distances.length === 0) return undefined;
  const { rows } = await tx.execute<{ distance_m: number; seconds: number; days_ago: number }>(
    sql`select d.distance_m, r.seconds, r.days_ago
        from unnest(array[${sql.join(
          distances.map((d) => sql`${d}::float8`),
          sql`, `,
        )}]) as d(distance_m)
        cross join lateral (
          select e.elapsed_s as seconds,
                 floor(extract(epoch from (${scope.before}::timestamptz - a.started_at)) / 86400)::int as days_ago
          from app.activity_best_efforts e join app.activities a on a.id = e.activity_id
          where e.user_id = app.current_user_id() and e.sport = ${scope.sport} and e.distance_m = d.distance_m
            and a.deleted_at is null and a.started_at < ${scope.before}::timestamptz
          order by e.elapsed_s, a.started_at
          limit 1
        ) r
        order by d.distance_m`,
  );
  if (rows.length === 0) return undefined;
  return rows.map((row) => ({ distanceM: row.distance_m, seconds: round(row.seconds, 0)!, daysAgo: row.days_ago }));
}
