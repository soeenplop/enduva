import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';
import { orphanOf } from '../plans/read.js';

/** Read-only, in the same units as the recorded series. Weight rates by time or distance,
 * so a short session does not dominate the estimate. Never mix sports or impute missing targets. */
export async function plannedLoads(tx: Transaction, end: string) {
  const { rows } = await tx.execute<{ date: string; load: number; incomplete: boolean }>(sql`
    with upcoming as (
      select s.date, coalesce(s.sport, 'strength') as sport,
             (s.targets->>'durationS')::float8 as seconds, (s.targets->>'distanceM')::float8 as metres
      from app.planned_sessions s join app.training_plans p on p.id = s.plan_id ${orphanOf}
      where s.user_id = app.current_user_id() and p.status = 'active' and s.kind <> 'rest'
        and (s.status in ('planned','moved') or o.orphan)
        and s.date between ${end}::date + 1 and ${end}::date + 14
    ), history as (
      select a.sport, l.load_value as points, a.duration_s as seconds, a.distance_m as metres
      from app.activities a join app.activity_load l on l.activity_id = a.id
      where a.user_id = app.current_user_id() and a.deleted_at is null and l.load_value > 0
        and l.local_date between ${end}::date - 89 and ${end}::date
      union all
      select 'strength', l.load_value, extract(epoch from w.ended_at - w.started_at), null
      from app.workouts w join app.workout_load l on l.workout_id = w.id
      where w.user_id = app.current_user_id() and w.deleted_at is null and l.load_value > 0
        and l.local_date between ${end}::date - 89 and ${end}::date
    ), rates as (
      select sport, sum(points) filter (where seconds > 0)::float8 / sum(seconds) filter (where seconds > 0) as per_second,
             sum(points) filter (where metres > 0)::float8 / sum(metres) filter (where metres > 0) as per_metre
      from history group by sport
    ), estimates as (
      select date, coalesce(seconds * per_second, metres * per_metre) as estimate
      from upcoming left join rates using (sport)
    )
    select date::text, coalesce(sum(estimate), 0)::float8 as load, bool_or(estimate is null) as incomplete
    from estimates group by date order by date`);
  return rows;
}
