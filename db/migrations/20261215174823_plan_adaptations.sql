CREATE TABLE "app"."plan_adaptations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"week_start" date NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"trigger" text NOT NULL,
	"reasons" text[] DEFAULT '{}'::text[] NOT NULL,
	"volume_percent" smallint,
	"max_zone" smallint,
	"summary" text,
	"changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"prompt" text,
	"model_id" text,
	"locale" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "plan_adaptations_status_check" CHECK ("app"."plan_adaptations"."status" in ('pending', 'applied', 'unchanged', 'skipped', 'failed')),
	CONSTRAINT "plan_adaptations_trigger_check" CHECK ("app"."plan_adaptations"."trigger" in ('scheduled', 'manual')),
	CONSTRAINT "plan_adaptations_volume_check" CHECK ("app"."plan_adaptations"."volume_percent" between 1 and 100),
	CONSTRAINT "plan_adaptations_zone_check" CHECK ("app"."plan_adaptations"."max_zone" between 1 and 5),
	CONSTRAINT "plan_adaptations_summary_check" CHECK (length("app"."plan_adaptations"."summary") between 1 and 2000),
	CONSTRAINT "plan_adaptations_changes_check" CHECK (jsonb_typeof("app"."plan_adaptations"."changes") = 'array'),
	CONSTRAINT "plan_adaptations_ai_check" CHECK (("app"."plan_adaptations"."prompt" is null) = ("app"."plan_adaptations"."model_id" is null) and ("app"."plan_adaptations"."prompt" is null) = ("app"."plan_adaptations"."summary" is null)
        and length("app"."plan_adaptations"."prompt") <= 200 and length("app"."plan_adaptations"."model_id") <= 200 and "app"."plan_adaptations"."locale" in ('de', 'en'))
);
--> statement-breakpoint
ALTER TABLE "app"."plan_adaptations" ADD CONSTRAINT "plan_adaptations_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."plan_adaptations" ADD CONSTRAINT "plan_adaptations_plan_id_user_id_training_plans_id_user_id_fk" FOREIGN KEY ("plan_id","user_id") REFERENCES "app"."training_plans"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plan_adaptations_plan_week_key" ON "app"."plan_adaptations" USING btree ("plan_id","week_start");--> statement-breakpoint
CREATE INDEX "plan_adaptations_user_idx" ON "app"."plan_adaptations" USING btree ("user_id","requested_at");--> statement-breakpoint
CREATE INDEX "plan_adaptations_pending_idx" ON "app"."plan_adaptations" USING btree ("requested_at") WHERE "app"."plan_adaptations"."status" = 'pending';--> statement-breakpoint

-- Weekly plan adaptation (task 4.5, ADR-0009 → Adaptation): ownership, RLS and grants of app.plan_adaptations, the
-- worker's write of the adapted sessions, the weekly queue and the health-data purge.
--
-- Flow: `POST /v1/plans/{id}/adaptations` (API) inserts the `pending` row of the plan's current week, or sets a
-- `failed` one back to `pending`; the worker's weekly run queues the same row through app.queue_due_plan_adaptations().
-- The worker decides, eases the week's open sessions (their targets only) and completes the row. Rows stay with the
-- plan (plan cascade) and go with the health-data purge: their reasons are derived from health data.

alter table app.plan_adaptations enable row level security;
alter table app.plan_adaptations force row level security;
create policy own_rows on app.plan_adaptations for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
-- Acting for no user, the worker sees the pending rows only: its queue.
create policy worker_pending_scan on app.plan_adaptations for select to enduva_worker
  using ((select app.current_user_id()) is null and status = 'pending');

grant select, insert (user_id, plan_id, week_start, trigger), update (status, trigger, requested_at)
  on app.plan_adaptations to enduva_api;
grant select,
  update (status, reasons, volume_percent, max_zone, summary, changes, prompt, model_id, locale, completed_at)
  on app.plan_adaptations to enduva_worker;

-- The worker eases the targets of open sessions; the restrictive `worker_link_only` policy still holds for its writes.
grant update (targets) on app.planned_sessions to enduva_worker;

-- The weekly queue and the purge (below) act across users.
grant select (id, user_id, status, start_date, end_date) on app.training_plans to enduva_definer;
grant select, insert (user_id, plan_id, week_start, trigger), delete on app.plan_adaptations to enduva_definer;

set role enduva_definer;

-- Queues the adaptation of every active plan whose current week (a 7-day block from its start, in the user's time
-- zone) is its second or later and has no adaptation yet, for an account with an active `health_data` consent and no
-- deletion request; at most `p_limit`. Returns how many it queued. Like app.queue_due_hevy_syncs(), the profile's row
-- lock (`for key share`) orders the insert with the account purge; the unique (plan_id, week_start) makes a second run
-- a no-op.
create function app.queue_due_plan_adaptations(p_limit pg_catalog.int4)
  returns pg_catalog.int4
  language sql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
    with due as (
      select t.id, t.user_id,
             t.start_date operator(pg_catalog.+)
               (7 operator(pg_catalog.*) ((d.today operator(pg_catalog.-) t.start_date) operator(pg_catalog./) 7))
               as week_start
      from app.training_plans t
      join app.profiles p on p.user_id operator(pg_catalog.=) t.user_id
      cross join lateral (select (pg_catalog.now() at time zone p.time_zone)::pg_catalog.date as today) d
      where t.status operator(pg_catalog.=) 'active'
        and d.today operator(pg_catalog.-) t.start_date operator(pg_catalog.>=) 7
        and d.today operator(pg_catalog.<=) t.end_date
        and exists (select from app.consents k
                    where k.user_id operator(pg_catalog.=) t.user_id
                      and k.purpose operator(pg_catalog.=) 'health_data'
                      and k.revoked_at is null)
        and not exists (select from app.account_deletions x where x.user_id operator(pg_catalog.=) t.user_id)
      for key share of p
    ), open as (
      select due.* from due
      where not exists (select from app.plan_adaptations a
                        where a.plan_id operator(pg_catalog.=) due.id
                          and a.week_start operator(pg_catalog.=) due.week_start)
      order by due.week_start, due.id
      limit p_limit
    ), inserted as (
      insert into app.plan_adaptations (user_id, plan_id, week_start, trigger)
      select user_id, id, week_start, 'scheduled' from open
      on conflict (plan_id, week_start) do nothing
      returning 1
    )
    select pg_catalog.count(*)::pg_catalog.int4 from inserted
  $$;

revoke all on function app.queue_due_plan_adaptations(pg_catalog.int4) from public;
grant execute on function app.queue_due_plan_adaptations(pg_catalog.int4) to enduva_worker;

-- The health-data purge (baseline_health_data_purge) also deletes plan adaptations, like the overall analyses.
create or replace function app.health_data_purge_rows(p_user pg_catalog.uuid, p_before pg_catalog.timestamptz)
  returns pg_catalog.bool
  language plpgsql
  volatile
  set search_path = pg_catalog, pg_temp
  as $$
declare
  n pg_catalog.int8;
  synced pg_catalog.int8 := 0;
  sources pg_catalog.int8 := 0;
  other pg_catalog.int8 := 0;
  load_from pg_catalog.date;
begin
  perform from app.sync_state where user_id = p_user for update;

  delete from app.activities where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; synced := synced + n; sources := sources + n;
  delete from app.workouts where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; synced := synced + n; sources := sources + n;
  -- Exercises and sets of a workout created before the cutoff cascade; these are ones added to a later workout
  -- before the cutoff, which can't happen, but the cutoff rule holds for every row.
  delete from app.workout_exercises where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; synced := synced + n;
  delete from app.workout_sets where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; synced := synced + n;
  delete from app.vo2max_readings where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; synced := synced + n;
  delete from app.body_metrics where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; synced := synced + n;
  delete from app.diary_entries where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; synced := synced + n;
  delete from app.water_entries where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; synced := synced + n;
  delete from app.dishes where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; synced := synced + n;

  delete from app.activity_imports where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; other := other + n;
  delete from app.daily_active_energy where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; other := other + n;
  delete from app.medication_periods where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; other := other + n;
  delete from app.nutrition_goals where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; other := other + n;
  delete from app.user_thresholds where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; other := other + n;
  delete from app.ai_recognitions where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; other := other + n;
  delete from app.overall_analyses where user_id = p_user and requested_at < p_before;
  get diagnostics n = row_count; other := other + n;
  delete from app.plan_adaptations where user_id = p_user and requested_at < p_before;
  get diagnostics n = row_count; other := other + n;
  delete from app.hevy_workouts where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; other := other + n;
  delete from app.coach_messages where user_id = p_user and created_at < p_before;
  get diagnostics n = row_count; other := other + n;
  update app.profiles set height_cm = null
    where user_id = p_user and height_cm is not null
      and (height_updated_at is null or height_updated_at < p_before);
  get diagnostics n = row_count; other := other + n;

  if sources > 0 then
    select min(date) into load_from from app.daily_training_load where user_id = p_user;
    delete from app.daily_training_load where user_id = p_user;
    if load_from is not null
       and (exists (select from app.activities where user_id = p_user)
            or exists (select from app.workouts where user_id = p_user)) then
      insert into app.training_load_recompute as r (user_id, from_date) values (p_user, load_from)
        on conflict (user_id) do update set from_date = least(r.from_date, excluded.from_date);
    end if;
  end if;

  if synced > 0 then
    update app.sync_state
      set last_seq = last_seq + 1, purged_seq = last_seq + 1, seq_xact = null
      where user_id = p_user;
  end if;

  insert into app.health_data_purges as h (user_id, purged_before, objects_removed_at) values (p_user, p_before, null)
    on conflict (user_id) do update
      set purged_before = excluded.purged_before, objects_removed_at = null
      where h.purged_before < excluded.purged_before;

  return synced + other > 0;
end
$$;

set role enduva_owner;
