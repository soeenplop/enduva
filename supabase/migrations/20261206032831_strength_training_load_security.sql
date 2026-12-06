-- Strength sessions in the training load (task 2.12, ADR-0006): ownership, RLS and grants of app.workout_load. The
-- backfill of older workouts is in …_strength_training_load_backfill_security. Hand-written.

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
