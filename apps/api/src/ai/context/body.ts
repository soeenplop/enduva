// The body block of an AI context (#520): the weight trend (weekly means), body fat if known, and the weight goal with
// its pace, so an analysis can compare the trend with the goal. Values only: no measurement times, sources or devices.
// The goal is part of the nutrition setup, so it is included only with the `ai_nutrition` consent besides the
// feature's own; load the block in the egress transaction, like the nutrition block (egress.ts).
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { hasActiveConsent } from '../../consent/consent.js';
import { round } from './round.js';

/** Weeks of weight trend. */
export const BODY_WEEKS = 8;

type N = number | null;

export interface BodyContext {
  /** Mean weight (kg) per week with a measurement; weeksAgo 0 = the 7 days up to `at`. Newest first. */
  readonly weightWeeks?: readonly { readonly weeksAgo: number; readonly kg: number }[];
  /** The latest weight (kg) and how many days before `at` it was measured; may be older than the trend. */
  readonly latestWeight?: { readonly kg: number; readonly daysAgo: number };
  /** Body fat (%): the latest, and the earliest in the trend's weeks. */
  readonly bodyFat?: { readonly percent: number; readonly daysAgo: number; readonly earlierPercent: N };
  /** The nutrition goal's direction and pace (kg per week; 0 for `maintain`); only with `ai_nutrition`. */
  readonly goal?: { readonly type: string; readonly paceKgPerWeek: number };
}

/** The body block up to `at` (ISO 8601). Undefined if the user has no weight, body fat or (included) goal. */
export async function bodyContext(tx: Transaction, scope: { readonly at: string }): Promise<BodyContext | undefined> {
  const at = sql`${scope.at}::timestamptz`;
  const live = sql`deleted_at is null and measured_at <= ${at}`;
  const { rows: weeks } = await tx.execute<{ weeks_ago: number; kg: number }>(
    sql`select floor(extract(epoch from (${at} - measured_at)) / 604800)::int as weeks_ago, avg(value)::float8 as kg
        from app.body_metrics
        where ${live} and kind = 'weight' and measured_at > ${at} - make_interval(weeks => ${BODY_WEEKS})
        group by 1 order by 1`,
  );
  const { rows: last } = await tx.execute<{ kind: string; value: number; days_ago: number; earlier: N }>(
    sql`select distinct on (kind) kind, value, extract(epoch from (${at} - measured_at))::int / 86400 as days_ago,
               (select e.value from app.body_metrics e
                where e.deleted_at is null and e.kind = m.kind
                  and e.measured_at > ${at} - make_interval(weeks => ${BODY_WEEKS})
                  and e.measured_at < m.measured_at
                order by e.measured_at limit 1) as earlier
        from app.body_metrics m
        where ${live} and kind in ('weight', 'body_fat')
        order by kind, measured_at desc`,
  );
  const { rows: goals } = (await hasActiveConsent(tx, 'ai_nutrition'))
    ? await tx.execute<{ goal: string; pace: number }>(
        sql`select goal, pace_kg_per_week::float8 as pace from app.nutrition_goals
            where user_id = app.current_user_id()`,
      )
    : { rows: [] };
  const weight = last.find((row) => row.kind === 'weight');
  const fat = last.find((row) => row.kind === 'body_fat');
  const goal = goals[0];
  const context: BodyContext = {
    ...(weeks.length === 0 ? {} : { weightWeeks: weeks.map((w) => ({ weeksAgo: w.weeks_ago, kg: round(w.kg, 1)! })) }),
    ...(weight === undefined ? {} : { latestWeight: { kg: round(weight.value, 1)!, daysAgo: weight.days_ago } }),
    ...(fat === undefined
      ? {}
      : { bodyFat: { percent: round(fat.value, 1)!, daysAgo: fat.days_ago, earlierPercent: round(fat.earlier, 1) } }),
    ...(goal === undefined ? {} : { goal: { type: goal.goal, paceKgPerWeek: round(goal.pace, 2)! } }),
  };
  return Object.keys(context).length === 0 ? undefined : context;
}
