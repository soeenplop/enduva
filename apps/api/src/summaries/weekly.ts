// Weekly summary (task 4.7): loads one calendar week of the user's records (planned sessions, activities, workouts,
// diary days and their targets, the load series) and lets the domain aggregate them (packages/domain →
// summary/weekly). Computed on every request and stored nowhere, so it needs no export or purge of its own; the records
// it reads have theirs.
import type { WeeklySummary } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import {
  addDays,
  type SummaryActivity,
  type SummaryNutritionDay,
  type SummarySession,
  type SummaryWorkout,
  weeklySummary,
  weekStartOf,
} from '@enduva/domain';
import { sql } from 'drizzle-orm';

import { loggedDays } from '../ai/context/nutrition.js';
import { nutritionTargetsOn } from '../nutrition/targets.js';
import { readSessions } from '../plans/read.js';
import { ProblemException } from '../problem/problem.js';

/** The local day a session started on. */
type StartDay = { readonly day: string };

/** The summary of the week holding `day`, or of the last complete week. Checks no consent: the caller does. */
export async function readWeeklySummary(tx: Transaction, day: string | undefined): Promise<WeeklySummary> {
  const { rows } = await tx.execute<{ today: string; week_start: number; load_model: string }>(
    sql`select (now() at time zone p.time_zone)::date::text as today, coalesce(s.week_start, 1)::int as week_start,
               p.load_model
        from app.profiles p left join app.user_settings s on s.user_id = p.user_id
        where p.user_id = app.current_user_id()`,
  );
  const settings = rows[0];
  if (settings === undefined) throw new ProblemException('unauthorized');
  const weekStart = weekStartOf(day ?? addDays(settings.today, -7), settings.week_start);
  const weekEnd = addDays(weekStart, 6);
  const from = sql`${weekStart}::date`;
  const until = sql`${weekStart}::date + 7`;

  const sessions = (
    await readSessions(tx, sql`p.status <> 'archived' and s.kind <> 'rest' and s.date >= ${from} and s.date < ${until}`)
  ).map((s): SummarySession => ({
    kind: s.kind as SummarySession['kind'],
    status: s.status as SummarySession['status'],
  }));

  const { rows: activities } = await tx.execute<SummaryActivity & StartDay>(
    sql`select app.local_date(a.started_at, a.time_zone)::text as day, a.sport, a.duration_s::float8 as "durationS", a.distance_m::float8 as "distanceM",
               l.load_value::float8 as load, a.rpe
        from app.activities a left join app.activity_load l on l.activity_id = a.id
        where a.user_id = app.current_user_id() and a.deleted_at is null
          and app.local_date(a.started_at, a.time_zone) >= ${from}
          and app.local_date(a.started_at, a.time_zone) < ${until}`,
  );

  const { rows: workouts } = await tx.execute<SummaryWorkout & StartDay>(
    sql`select app.local_date(w.started_at, w.time_zone)::text as day, extract(epoch from (w.ended_at - w.started_at))::float8 as "durationS",
               coalesce(v.sets, 0)::int as "workingSets", coalesce(v.volume, 0)::float8 as "volumeKg",
               l.load_value::float8 as load, w.rpe
        from app.workouts w left join app.workout_load l on l.workout_id = w.id
        left join lateral (
          select count(*) as sets, sum(s.weight_kg * s.reps) as volume
          from app.workout_exercises we join app.workout_sets s on s.workout_exercise_id = we.id
          where we.workout_id = w.id and we.deleted_at is null and s.deleted_at is null
            and s.completed_at is not null and s.kind <> 'warmup') v on true
        where w.user_id = app.current_user_id() and w.deleted_at is null and w.ended_at is not null
          and app.local_date(w.started_at, w.time_zone) >= ${from}
          and app.local_date(w.started_at, w.time_zone) < ${until}`,
  );

  // The targets follow the goal as it is now: `app.nutrition_goals` keeps one row per user and no history, so a
  // past week is judged against the current goal (with that week's weight, activity and medication).
  const nutrition: SummaryNutritionDay[] = [];
  for (const row of await loggedDays(tx, { day: weekEnd, days: 7 })) {
    const { target } = await nutritionTargetsOn(tx, row.date);
    nutrition.push({
      date: row.date,
      intake: { kcal: row.kcal, proteinG: row.protein, carbsG: row.carbs, fatG: row.fat },
      target:
        target === undefined
          ? null
          : { kcal: target.totalKcal, proteinG: target.proteinG, carbsG: target.carbsG, fatG: target.fatG },
    });
  }

  // The series is dense from its first day on, so the day before the week has a value unless it starts later.
  const { rows: load } = await tx.execute<{ ctl_end: number; tsb_end: number; ctl_start: number | null }>(
    sql`select e.ctl::float8 as ctl_end, e.tsb::float8 as tsb_end,
               (select b.ctl::float8 from app.daily_training_load b
                where b.user_id = app.current_user_id() and b.date = ${from} - 1) as ctl_start
        from app.daily_training_load e
        where e.user_id = app.current_user_id() and e.date >= ${from} and e.date < ${until}
        order by e.date desc limit 1`,
  );
  const series = load[0];

  const summary = weeklySummary({
    sessions,
    activities,
    workouts,
    nutrition: nutrition.reverse(),
    load:
      series === undefined ? undefined : { ctlEnd: series.ctl_end, ctlStart: series.ctl_start, tsbEnd: series.tsb_end },
  });
  const trainingDays = [...new Set([...activities, ...workouts].map((row) => row.day))].sort();
  return {
    weekStart,
    weekEnd,
    complete: settings.today > weekEnd,
    ...summary,
    training: { ...summary.training, trainingDays, loadModel: settings.load_model },
  };
}
