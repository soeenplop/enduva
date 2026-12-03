-- Daily training load (task 1.12b, ADR-0006): ownership, RLS and grants of app.daily_training_load and
-- app.training_load_recompute, and the new app.activity_load column. Hand-written.

grant insert (local_date), update (local_date) on app.activity_load to enduva_api, enduva_worker;

-- app.training_load_recompute: requested wherever a load changes (API, import worker), drained by the worker --------

alter table app.training_load_recompute owner to enduva_owner;
alter table app.training_load_recompute enable row level security;
alter table app.training_load_recompute force row level security;
create policy own_rows on app.training_load_recompute for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
-- Acting for no user, the worker finds the users with a pending recompute, then works each in their own transaction.
create policy worker_recompute_scan on app.training_load_recompute for select to enduva_worker
  using ((select app.current_user_id()) is null);

grant select, insert (user_id, from_date, requested_at), update (from_date, requested_at)
  on app.training_load_recompute to enduva_api, enduva_worker;
grant delete on app.training_load_recompute to enduva_worker;

-- app.daily_training_load: derived, written only by the recompute job; rows go with the account ---------------------

alter table app.daily_training_load owner to enduva_owner;
alter table app.daily_training_load enable row level security;
alter table app.daily_training_load force row level security;
create policy own_rows on app.daily_training_load for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

grant select on app.daily_training_load to enduva_api;
grant select, insert (user_id, date, load, ctl, atl, tsb), update (load, ctl, atl, tsb)
  on app.daily_training_load to enduva_worker;

-- Backfill: every user with activities gets their loads and series computed from their first activity on; a load
-- computed before this migration has no local_date, so the job recomputes it.
insert into app.training_load_recompute (user_id, from_date)
select user_id, min(app.local_date(started_at, time_zone)) from app.activities where deleted_at is null
group by user_id;
