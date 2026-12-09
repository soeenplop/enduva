// The multi-sport overview of an AI context (#520): endurance volume per sport over the last weeks against the weeks
// before, and the intensity distribution of the recent ones (time by the load's intensity factor). Aggregates only:
// no titles, notes, start times or routes.
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { round } from './round.js';

/** Weeks of each of the two compared windows: the recent ones and the ones before. */
export const SPORTS_WINDOW_WEEKS = 4;
/** Most sports, by recent moving time. */
export const SPORTS_MAX = 6;
/** Intensity factor bounds (ADR-0006): below the first is easy, from the second on hard. */
export const INTENSITY_BOUNDS = [0.75, 0.9] as const;

type N = number | null;

export interface SportWindow {
  readonly sessions: number;
  readonly distanceKm: number;
  readonly movingHours: number;
  readonly load: number;
  /** Mean metres per heartbeat of the sessions with speed and heart rate: higher is more efficient. */
  readonly metresPerBeat: N;
}

export interface SportVolume {
  readonly sport: string;
  /** The last `SPORTS_WINDOW_WEEKS` weeks before `before`. */
  readonly recent: SportWindow;
  /** The `SPORTS_WINDOW_WEEKS` weeks before those. */
  readonly previous: SportWindow;
}

export interface SportsOverview {
  readonly sports: readonly SportVolume[];
  /** Share (%) of the recent moving time by intensity factor; `unknown` without a load. */
  readonly intensity: {
    readonly easy: number;
    readonly moderate: number;
    readonly hard: number;
    readonly unknown: number;
  };
}

/** The overview before `before` (ISO 8601). Undefined without any endurance session in the two windows. */
export async function sportsOverview(
  tx: Transaction,
  scope: { readonly before: string },
): Promise<SportsOverview | undefined> {
  const before = sql`${scope.before}::timestamptz`;
  const weeks = SPORTS_WINDOW_WEEKS;
  const { rows } = await tx.execute<{
    sport: string;
    recent: boolean;
    sessions: number;
    distance_m: number;
    moving_s: number;
    load: number;
    metres_per_beat: N;
    easy_s: number;
    moderate_s: number;
    hard_s: number;
  }>(
    sql`select a.sport, a.started_at >= ${before} - make_interval(weeks => ${weeks}) as recent,
               count(*)::int as sessions, coalesce(sum(a.distance_m), 0)::float8 as distance_m,
               coalesce(sum(coalesce(a.moving_time_s, a.duration_s)), 0)::float8 as moving_s,
               coalesce(sum(l.load_value), 0)::float8 as load,
               avg(a.avg_speed_mps * 60 / a.avg_heart_rate) filter (where a.avg_speed_mps > 0 and a.avg_heart_rate > 0)::float8
                 as metres_per_beat,
               coalesce(sum(coalesce(a.moving_time_s, a.duration_s)) filter (where l.intensity_factor < ${INTENSITY_BOUNDS[0]}), 0)::float8 as easy_s,
               coalesce(sum(coalesce(a.moving_time_s, a.duration_s)) filter (where l.intensity_factor >= ${INTENSITY_BOUNDS[0]}
                 and l.intensity_factor < ${INTENSITY_BOUNDS[1]}), 0)::float8 as moderate_s,
               coalesce(sum(coalesce(a.moving_time_s, a.duration_s)) filter (where l.intensity_factor >= ${INTENSITY_BOUNDS[1]}), 0)::float8 as hard_s
        from app.activities a left join app.activity_load l on l.activity_id = a.id
        where a.deleted_at is null and a.started_at < ${before}
          and a.started_at >= ${before} - make_interval(weeks => ${2 * weeks})
        group by 1, 2`,
  );
  if (rows.length === 0) return undefined;
  const empty = { sport: '', sessions: 0, distance_m: 0, moving_s: 0, load: 0, metres_per_beat: null };
  const window = (row: Omit<(typeof rows)[number], 'recent' | 'easy_s' | 'moderate_s' | 'hard_s'> | undefined) => {
    const r = row ?? empty;
    return {
      sessions: r.sessions,
      distanceKm: round(r.distance_m / 1000, 1)!,
      movingHours: round(r.moving_s / 3600, 1)!,
      load: round(r.load, 0)!,
      metresPerBeat: round(r.metres_per_beat, 2),
    };
  };
  const recentTime = (sport: string) => rows.find((r) => r.sport === sport && r.recent)?.moving_s ?? 0;
  const sports = [...new Set(rows.map((r) => r.sport))]
    .toSorted((a, b) => recentTime(b) - recentTime(a) || a.localeCompare(b))
    .slice(0, SPORTS_MAX)
    .map((sport) => ({
      sport,
      recent: window(rows.find((r) => r.sport === sport && r.recent)),
      previous: window(rows.find((r) => r.sport === sport && !r.recent)),
    }));
  const recent = rows.filter((r) => r.recent);
  const total = recent.reduce((sum, r) => sum + r.moving_s, 0);
  const share = (seconds: number) => (total > 0 ? round((seconds / total) * 100, 0)! : 0);
  const easy = recent.reduce((sum, r) => sum + r.easy_s, 0);
  const moderate = recent.reduce((sum, r) => sum + r.moderate_s, 0);
  const hard = recent.reduce((sum, r) => sum + r.hard_s, 0);
  return {
    sports,
    intensity: {
      easy: share(easy),
      moderate: share(moderate),
      hard: share(hard),
      unknown: share(total - easy - moderate - hard),
    },
  };
}
