-- Strength training (task 2.2): ownership, RLS, grants and triggers of the synced entities routine_folder, routine,
-- workout, workout_exercise and workout_set (ADR-0004), and their registration. Each table follows the synced-table
-- checklist (packages/db/README.md → Synced tables). Hand-written.
--
-- The API writes every client-supplied column through the sync push; the database sets the feed columns. A delete
-- sets deleted_at; only the worker's purge removes rows. A child may move to another parent of the same user (the
-- composite foreign keys).

-- app.routine_folders -------------------------------------------------------------------------------------------------

alter table app.routine_folders owner to enduva_owner;
alter table app.routine_folders enable row level security;
alter table app.routine_folders force row level security;
create policy own_rows on app.routine_folders for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy worker_purge_scan on app.routine_folders for select to enduva_worker
  using ((select app.current_user_id()) is null and deleted_at < (select app.sync_retention_cutoff()));
create policy delete_expired_only on app.routine_folders as restrictive for delete to enduva_worker
  using (deleted_at < (select app.sync_retention_cutoff()));

create trigger sync_stamp before insert or update on app.routine_folders
  for each row execute function app.sync_stamp();

grant select,
  insert (id, user_id, name, sort_order),
  update (name, sort_order, deleted_at)
  on app.routine_folders to enduva_api;
grant select, delete on app.routine_folders to enduva_worker;

-- app.routines --------------------------------------------------------------------------------------------------------

alter table app.routines owner to enduva_owner;
alter table app.routines enable row level security;
alter table app.routines force row level security;
create policy own_rows on app.routines for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy worker_purge_scan on app.routines for select to enduva_worker
  using ((select app.current_user_id()) is null and deleted_at < (select app.sync_retention_cutoff()));
create policy delete_expired_only on app.routines as restrictive for delete to enduva_worker
  using (deleted_at < (select app.sync_retention_cutoff()));

create trigger sync_stamp before insert or update on app.routines
  for each row execute function app.sync_stamp();

grant select,
  insert (id, user_id, folder_id, name, notes, sort_order, exercises),
  update (folder_id, name, notes, sort_order, exercises, deleted_at)
  on app.routines to enduva_api;
grant select, delete on app.routines to enduva_worker;

-- app.workouts --------------------------------------------------------------------------------------------------------

alter table app.workouts owner to enduva_owner;
alter table app.workouts enable row level security;
alter table app.workouts force row level security;
create policy own_rows on app.workouts for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy worker_purge_scan on app.workouts for select to enduva_worker
  using ((select app.current_user_id()) is null and deleted_at < (select app.sync_retention_cutoff()));
create policy delete_expired_only on app.workouts as restrictive for delete to enduva_worker
  using (deleted_at < (select app.sync_retention_cutoff()));

create trigger sync_stamp before insert or update on app.workouts
  for each row execute function app.sync_stamp();

grant select,
  insert (id, user_id, routine_id, title, started_at, ended_at, time_zone, notes, source, recording_mode,
    healthkit_save_owner, healthkit_status, healthkit_workout_uuid, avg_heart_rate, max_heart_rate, energy_kcal, rpe),
  update (routine_id, title, started_at, ended_at, time_zone, notes, source, recording_mode, healthkit_save_owner,
    healthkit_status, healthkit_workout_uuid, avg_heart_rate, max_heart_rate, energy_kcal, rpe, deleted_at)
  on app.workouts to enduva_api;
grant select, delete on app.workouts to enduva_worker;

-- app.workout_exercises -----------------------------------------------------------------------------------------------

alter table app.workout_exercises owner to enduva_owner;
alter table app.workout_exercises enable row level security;
alter table app.workout_exercises force row level security;
create policy own_rows on app.workout_exercises for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy worker_purge_scan on app.workout_exercises for select to enduva_worker
  using ((select app.current_user_id()) is null and deleted_at < (select app.sync_retention_cutoff()));
create policy delete_expired_only on app.workout_exercises as restrictive for delete to enduva_worker
  using (deleted_at < (select app.sync_retention_cutoff()));

create trigger sync_stamp before insert or update on app.workout_exercises
  for each row execute function app.sync_stamp();

grant select,
  insert (id, user_id, workout_id, exercise_id, sort_order, superset_group, notes),
  update (workout_id, exercise_id, sort_order, superset_group, notes, deleted_at)
  on app.workout_exercises to enduva_api;
grant select, delete on app.workout_exercises to enduva_worker;

-- app.workout_sets ----------------------------------------------------------------------------------------------------

alter table app.workout_sets owner to enduva_owner;
alter table app.workout_sets enable row level security;
alter table app.workout_sets force row level security;
create policy own_rows on app.workout_sets for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy worker_purge_scan on app.workout_sets for select to enduva_worker
  using ((select app.current_user_id()) is null and deleted_at < (select app.sync_retention_cutoff()));
create policy delete_expired_only on app.workout_sets as restrictive for delete to enduva_worker
  using (deleted_at < (select app.sync_retention_cutoff()));

create trigger sync_stamp before insert or update on app.workout_sets
  for each row execute function app.sync_stamp();

grant select,
  insert (id, user_id, workout_exercise_id, sort_order, kind, weight_kg, reps, duration_s, distance_m, rpe,
    rir, completed_at),
  update (workout_exercise_id, sort_order, kind, weight_kg, reps, duration_s, distance_m, rpe, rir, completed_at,
    deleted_at)
  on app.workout_sets to enduva_api;
grant select, delete on app.workout_sets to enduva_worker;

insert into app.sync_entities (name)
values ('routine_folder'), ('routine'), ('workout'), ('workout_exercise'), ('workout_set');
