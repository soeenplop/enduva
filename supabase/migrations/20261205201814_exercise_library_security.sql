-- Exercise library (task 2.1): ownership, RLS, grants and triggers of app.exercises and app.exercise_translations.
-- Global exercises (owner_user_id null) are readable by every signed-in user and written only by migrations (the
-- seed is 20261205201817_exercise_library_seed.sql); custom exercises are their owner's alone. Hand-written.

-- app.exercises ------------------------------------------------------------------------------------------------------

alter table app.exercises owner to enduva_owner;
alter table app.exercises enable row level security;
alter table app.exercises force row level security;
create policy read_library on app.exercises for select to enduva_api, enduva_worker
  using (owner_user_id is null);
create policy own_rows on app.exercises for all to enduva_api, enduva_worker
  using (owner_user_id = (select app.current_user_id()))
  with check (owner_user_id = (select app.current_user_id()));

create trigger set_updated_at before update on app.exercises
  for each row execute function app.set_updated_at();

-- The API never supplies source, slug or source_id: a new row is `custom`, and the owner check requires its owner.
grant select,
  insert (owner_user_id, type, equipment, primary_muscles, secondary_muscles, mechanic, force),
  update (type, equipment, primary_muscles, secondary_muscles, mechanic, force),
  delete
  on app.exercises to enduva_api;
grant select on app.exercises to enduva_worker;

-- app.exercise_translations: visible with their exercise, writable only for the caller's own exercises ---------------

alter table app.exercise_translations owner to enduva_owner;
alter table app.exercise_translations enable row level security;
alter table app.exercise_translations force row level security;
create policy read_visible on app.exercise_translations for select to enduva_api, enduva_worker
  using (exists (
    select from app.exercises e
    where e.id = exercise_id and (e.owner_user_id is null or e.owner_user_id = (select app.current_user_id()))
  ));
create policy own_rows on app.exercise_translations for all to enduva_api, enduva_worker
  using (exists (
    select from app.exercises e where e.id = exercise_id and e.owner_user_id = (select app.current_user_id())
  ))
  with check (exists (
    select from app.exercises e where e.id = exercise_id and e.owner_user_id = (select app.current_user_id())
  ));

grant select,
  insert (exercise_id, locale, name, aliases, instructions),
  update (name, aliases, instructions),
  delete
  on app.exercise_translations to enduva_api;
grant select on app.exercise_translations to enduva_worker;
