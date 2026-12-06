-- Strength sessions in the training load (task 2.12, ADR-0006): ownership, RLS and grants of app.workout_load, and a
-- recompute request for every user who already logged a rated workout. Hand-written.

-- app.workout_load: derived, written wherever a workout is written (API) and by the recompute job ------------------

alter table app.workout_load owner to enduva_owner;
alter table app.workout_load enable row level security;
alter table app.workout_load force row level security;
create policy own_rows on app.workout_load for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

-- The row goes with its workout (the purge's cascade) or the account; nobody deletes it directly.
grant select,
  insert (workout_id, user_id, load_value, method, intensity_factor, workout_version, local_date, computed_at),
  update (load_value, method, intensity_factor, workout_version, local_date, computed_at)
  on app.workout_load to enduva_api, enduva_worker;

-- Backfill: the recompute job computes the loads of workouts logged before this task from their first day on.
insert into app.training_load_recompute as r (user_id, from_date, requested_at)
select w.user_id, min(app.local_date(w.started_at, w.time_zone)), clock_timestamp()
from app.workouts w
where w.deleted_at is null and w.rpe is not null and w.ended_at is not null
group by w.user_id
on conflict (user_id) do update
  set from_date = least(r.from_date, excluded.from_date), requested_at = excluded.requested_at;
