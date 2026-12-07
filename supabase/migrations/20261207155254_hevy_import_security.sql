-- Hevy sync (#293): ownership, RLS and grants of the import's mapping tables, and what the `hevy-sync` job writes.
-- Hand-written.
--
-- The job (src/hevy/sync.ts in apps/api) creates and updates the user's workouts with their exercises and sets, the
-- way the sync push does: app.sync_begin() first, the stamp trigger sets version and change_seq, a delete leaves
-- tombstones. Hevy exercises without a library counterpart become the user's custom exercises. Both mapping tables go
-- with the account (profile cascade) and are exported.

-- Ownership and RLS -----------------------------------------------------------------------------------------------

alter table app.hevy_workouts owner to enduva_owner;
alter table app.hevy_workouts enable row level security;
alter table app.hevy_workouts force row level security;
create policy own_rows on app.hevy_workouts for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create trigger set_updated_at before update on app.hevy_workouts
  for each row execute function app.set_updated_at();

alter table app.hevy_exercises owner to enduva_owner;
alter table app.hevy_exercises enable row level security;
alter table app.hevy_exercises force row level security;
create policy own_rows on app.hevy_exercises for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create trigger set_updated_at before update on app.hevy_exercises
  for each row execute function app.set_updated_at();

-- Grants ----------------------------------------------------------------------------------------------------------

grant select, insert (user_id, hevy_workout_id, workout_id, hevy_updated_at), update (workout_id, hevy_updated_at)
  on app.hevy_workouts to enduva_worker;
grant select, insert (user_id, template_id, exercise_id), update (exercise_id) on app.hevy_exercises to enduva_worker;

-- The workout columns an import sets; the HealthKit, heart-rate, energy and session-RPE columns stay the device's.
grant insert (id, user_id, title, started_at, ended_at, time_zone, notes, source, recording_mode, healthkit_save_owner),
  update (title, started_at, ended_at, notes, deleted_at)
  on app.workouts to enduva_worker;
-- An updated Hevy workout replaces its exercises and sets: the old ones become tombstones.
grant insert (id, user_id, workout_id, exercise_id, sort_order, superset_group, notes), update (deleted_at)
  on app.workout_exercises to enduva_worker;
grant insert (id, user_id, workout_exercise_id, sort_order, kind, weight_kg, reps, duration_s, distance_m, rpe,
              completed_at),
  update (deleted_at)
  on app.workout_sets to enduva_worker;
-- Custom exercises for Hevy exercises the library lacks.
grant insert (owner_user_id, type, equipment, primary_muscles, secondary_muscles) on app.exercises to enduva_worker;
grant insert (exercise_id, locale, name) on app.exercise_translations to enduva_worker;
