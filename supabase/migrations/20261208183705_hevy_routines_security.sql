-- Hevy routine import (#487): ownership, RLS and grants of the routine mapping table, and what the import writes.
-- Hand-written.
--
-- The import runs in the API on the user's request (POST /v1/integrations/hevy/routines/import, src/hevy/routines.ts
-- in apps/api), not in the worker: it creates and updates the user's routines through the grants the routine editor
-- already has, and maps Hevy exercises through app.hevy_exercises like the workout import, creating custom exercises
-- for those the library lacks. The mapping goes with the account (profile cascade) and is exported.

alter table app.hevy_routines owner to enduva_owner;
alter table app.hevy_routines enable row level security;
alter table app.hevy_routines force row level security;
create policy own_rows on app.hevy_routines for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create trigger set_updated_at before update on app.hevy_routines
  for each row execute function app.set_updated_at();

grant select, insert (user_id, hevy_routine_id, routine_id, routine_version, hevy_updated_at),
  update (routine_id, routine_version, hevy_updated_at)
  on app.hevy_routines to enduva_api;
-- The data export reads every table of the user as the worker.
grant select on app.hevy_routines to enduva_worker;
grant select, insert (user_id, template_id, exercise_id), update (exercise_id) on app.hevy_exercises to enduva_api;
