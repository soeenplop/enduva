// The load-balance block of an AI context (#520): the ramp rate of fitness, monotony and strain of the last week
// (Foster), and how the load splits between endurance and strength. Complements the training-load block (CTL, ATL,
// TSB, VO2max, thresholds); computed from the stored daily and per-session loads (ADR-0006).
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { round } from './round.js';

/** Days of monotony and strain. */
export const MONOTONY_DAYS = 7;
/** The ramp rate compares CTL with this many days earlier. */
export const RAMP_DAYS = 7;
/** Windows of the endurance/strength split, in days up to the reference day. */
export const SPLIT_DAYS = [7, 28] as const;

type N = number | null;

export interface LoadBalance {
  /** CTL change over the last `RAMP_DAYS` days; null without both values. */
  readonly rampRate: N;
  /** Mean ÷ standard deviation of the daily load over the last `MONOTONY_DAYS` days (rest days count as 0). */
  readonly monotony: N;
  /** Weekly load × monotony. */
  readonly strain: N;
  readonly weekLoad: number;
  /** Load of endurance sessions and strength workouts by window (days up to the reference day). */
  readonly split: readonly { readonly days: number; readonly endurance: number; readonly strength: number }[];
}

/** Monotony and strain of daily loads (rest days included as 0); null when the load doesn't vary or is 0. */
export function monotony(daily: readonly number[]): { monotony: N; strain: N; total: number } {
  const total = daily.reduce((sum, load) => sum + load, 0);
  if (daily.length === 0 || total === 0) return { monotony: null, strain: null, total };
  const mean = total / daily.length;
  const sd = Math.sqrt(daily.reduce((sum, load) => sum + (load - mean) ** 2, 0) / daily.length);
  if (sd === 0) return { monotony: null, strain: null, total };
  return { monotony: round(mean / sd, 2), strain: round(total * (mean / sd), 0), total };
}

/** The block on `day` (`YYYY-MM-DD`, local). Undefined without any load in the windows. */
export async function loadBalance(tx: Transaction, scope: { readonly day: string }): Promise<LoadBalance | undefined> {
  const day = sql`${scope.day}::date`;
  const { rows: daily } = await tx.execute<{ days_before: number; load: number; ctl: number }>(
    sql`select (${day} - date) as days_before, load::float8 as load, ctl::float8 as ctl
        from app.daily_training_load
        where user_id = app.current_user_id() and date <= ${day} and date > ${day} - ${RAMP_DAYS + 1}::int`,
  );
  const { rows: split } = await tx.execute<{ days: number; endurance: number; strength: number }>(
    sql`select d.days,
               (select coalesce(sum(l.load_value), 0) from app.activity_load l
                  join app.activities a on a.id = l.activity_id and a.deleted_at is null
                where l.local_date <= ${day} and l.local_date > ${day} - d.days)::float8 as endurance,
               (select coalesce(sum(l.load_value), 0) from app.workout_load l
                  join app.workouts w on w.id = l.workout_id and w.deleted_at is null
                where l.local_date <= ${day} and l.local_date > ${day} - d.days)::float8 as strength
        from (values ${sql.join(
          SPLIT_DAYS.map((d) => sql`(${d}::int)`),
          sql`, `,
        )}) as d(days) order by d.days`,
  );
  const byDay = new Map(daily.map((row) => [row.days_before, row]));
  const week = monotony(Array.from({ length: MONOTONY_DAYS }, (_, i) => byDay.get(i)?.load ?? 0));
  const ctlNow = byDay.get(0)?.ctl;
  const ctlBefore = byDay.get(RAMP_DAYS)?.ctl;
  const splits = split.map((row) => ({
    days: row.days,
    endurance: round(row.endurance, 0)!,
    strength: round(row.strength, 0)!,
  }));
  if (daily.length === 0 && splits.every((s) => s.endurance === 0 && s.strength === 0)) return undefined;
  return {
    rampRate: ctlNow === undefined || ctlBefore === undefined ? null : round(ctlNow - ctlBefore, 1),
    monotony: week.monotony,
    strain: week.strain,
    weekLoad: round(week.total, 0)!,
    split: splits,
  };
}
