// The body block of an AI context (#520): body weight as its smoothed trend (the body metrics' trend, task 3.3b) and
// how fast it moves, the latest body fat, and with the `ai_nutrition` consent the weight goal and pace of the
// nutrition goal it is compared with. Values only: no measurement times or sources.
//
// Load it in the egress transaction (`runPrompt`'s `loadInput`), like the nutrition block (egress.ts).
import type { Transaction } from '@enduva/db';
import { smoothBodyTrend } from '@enduva/domain';
import { sql } from 'drizzle-orm';

import { hasActiveConsent } from '../../consent/consent.js';
import { round } from './round.js';

/** Days of weigh-ins the trend is computed over, the reference day included. */
export const BODY_DAYS = 56;
/** The trend's rate compares with its value at least this many days before the latest weigh-in. */
export const BODY_RATE_DAYS = 28;

const DAY_MS = 86_400_000;

type N = number | null;

export interface BodyContext {
  /** Smoothed body weight at the latest weigh-in, kg. */
  readonly weightTrendKg: number;
  /** Days from the latest weigh-in to the reference day. */
  readonly lastWeighInDaysBefore: number;
  /** Change of the smoothed weight per week over the last `BODY_RATE_DAYS`+ days; null with too short a history. */
  readonly trendKgPerWeek: N;
  readonly weighIns: number;
  /** The latest body fat in the window, percent. */
  readonly bodyFatPercent: N;
  /** The weight goal and its pace in kg per week (magnitude); only with the `ai_nutrition` consent and a goal. */
  readonly goal?: { readonly goal: 'lose' | 'maintain' | 'gain'; readonly paceKgPerWeek: number };
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

/**
 * The body block on `day` (`YYYY-MM-DD`, local): weigh-ins of the `BODY_DAYS` up to it, one mean per local day.
 * Undefined without a weigh-in in that window.
 */
export async function bodyContext(tx: Transaction, scope: { readonly day: string }): Promise<BodyContext | undefined> {
  // The UTC bounds hold for every offset and only narrow the index scan; the local day is the exact check.
  const inWindow = sql`m.deleted_at is null
                       and m.measured_at >= ((${scope.day}::date - ${BODY_DAYS + 1}::int)::timestamp at time zone 'UTC')
                       and m.measured_at < ((${scope.day}::date::timestamp + interval '38 hours') at time zone 'UTC')
                       and app.local_date(m.measured_at, m.time_zone)
                       between ${scope.day}::date - ${BODY_DAYS - 1}::int and ${scope.day}::date`;
  const { rows } = await tx.execute<{ date: string; value: number }>(
    sql`select app.local_date(m.measured_at, m.time_zone)::text as date, avg(m.value)::float8 as value
        from app.body_metrics m where m.kind = 'weight' and ${inWindow}
        group by 1 order by 1`,
  );
  if (rows.length === 0) return undefined;
  const trend = smoothBodyTrend(rows);
  const latest = trend.at(-1)!;
  const earlier = trend.findLast((point) => daysBetween(point.date, latest.date) >= BODY_RATE_DAYS);
  const { rows: fat } = await tx.execute<{ value: number }>(
    sql`select m.value from app.body_metrics m where m.kind = 'body_fat' and ${inWindow}
        order by m.measured_at desc, m.id limit 1`,
  );
  const goal = (await hasActiveConsent(tx, 'ai_nutrition'))
    ? (
        await tx.execute<{ goal: 'lose' | 'maintain' | 'gain'; pace: number }>(
          sql`select goal, pace_kg_per_week as pace from app.nutrition_goals where user_id = app.current_user_id()`,
        )
      ).rows[0]
    : undefined;
  return {
    weightTrendKg: round(latest.trend, 1)!,
    lastWeighInDaysBefore: daysBetween(latest.date, scope.day),
    trendKgPerWeek:
      earlier === undefined
        ? null
        : round(((latest.trend - earlier.trend) * 7) / daysBetween(earlier.date, latest.date), 2),
    weighIns: rows.length,
    bodyFatPercent: round(fat[0]?.value, 1),
    ...(goal === undefined ? {} : { goal: { goal: goal.goal, paceKgPerWeek: round(goal.pace, 2)! } }),
  };
}
