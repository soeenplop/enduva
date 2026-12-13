-- Recipes and dishes (task 3.9): ownership, RLS, grants and triggers of the synced entities recipe and dish
-- (ADR-0004), their registration, and the diary entry's new dish columns. Each table follows the synced-table
-- checklist (packages/db/README.md → Synced tables). Hand-written.
--
-- The worker reads both tables for the data export and purges their tombstones.

-- app.recipes ---------------------------------------------------------------------------------------------------------

alter table app.recipes owner to enduva_owner;
alter table app.recipes enable row level security;
alter table app.recipes force row level security;
create policy own_rows on app.recipes for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy worker_purge_scan on app.recipes for select to enduva_worker
  using ((select app.current_user_id()) is null and deleted_at < (select app.sync_retention_cutoff()));
create policy delete_expired_only on app.recipes as restrictive for delete to enduva_worker
  using (deleted_at < (select app.sync_retention_cutoff()));

create trigger sync_stamp before insert or update on app.recipes
  for each row execute function app.sync_stamp();

grant select,
  insert (id, user_id, name, ingredients, servings, total_grams),
  update (name, ingredients, servings, total_grams, deleted_at)
  on app.recipes to enduva_api;
grant select, delete on app.recipes to enduva_worker;

-- app.dishes ----------------------------------------------------------------------------------------------------------

alter table app.dishes owner to enduva_owner;
alter table app.dishes enable row level security;
alter table app.dishes force row level security;
create policy own_rows on app.dishes for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy worker_purge_scan on app.dishes for select to enduva_worker
  using ((select app.current_user_id()) is null and deleted_at < (select app.sync_retention_cutoff()));
create policy delete_expired_only on app.dishes as restrictive for delete to enduva_worker
  using (deleted_at < (select app.sync_retention_cutoff()));

create trigger sync_stamp before insert or update on app.dishes
  for each row execute function app.sync_stamp();

grant select,
  insert (id, user_id, recipe_id, name, ingredients, servings, total_grams, cooked_on, finished),
  update (recipe_id, name, ingredients, servings, total_grams, cooked_on, finished, deleted_at)
  on app.dishes to enduva_api;
grant select, delete on app.dishes to enduva_worker;

-- app.diary_entries: the dish a portion was eaten from -----------------------------------------------------------------

grant insert (dish_id, dish_fraction), update (dish_id, dish_fraction) on app.diary_entries to enduva_api;

-- Links point into the writer's own account --------------------------------------------------------------------------
--
-- A diary entry's dish and a dish's recipe are links without a foreign key (a synced row is tombstoned, then purged,
-- and a portion keeps its snapshot). Setting or changing a link needs the target to be one of the writer's own rows,
-- live or tombstoned; a link that stays as it is isn't checked again, so it survives the purge of its target. A
-- violation is a check violation: the sync push rejects it (`constraint_violation`), REST answers 400. Security
-- invoker, so row-level security hides other accounts' rows as well.
create function app.diary_entries_own_dish() returns trigger
  language plpgsql
  set search_path = pg_catalog, pg_temp
as $$
begin
  if new.dish_id is not null and (tg_op = 'INSERT' or new.dish_id is distinct from old.dish_id)
     and not exists (select 1 from app.dishes d where d.id = new.dish_id and d.user_id = new.user_id) then
    raise exception 'A diary entry links to a dish of its own account'
      using errcode = 'check_violation', table = 'diary_entries', constraint = 'diary_entries_dish_owner_check';
  end if;
  return new;
end;
$$;
alter function app.diary_entries_own_dish() owner to enduva_owner;
revoke all on function app.diary_entries_own_dish() from public;

create trigger own_dish before insert or update of dish_id on app.diary_entries
  for each row execute function app.diary_entries_own_dish();

create function app.dishes_own_recipe() returns trigger
  language plpgsql
  set search_path = pg_catalog, pg_temp
as $$
begin
  if new.recipe_id is not null and (tg_op = 'INSERT' or new.recipe_id is distinct from old.recipe_id)
     and not exists (select 1 from app.recipes r where r.id = new.recipe_id and r.user_id = new.user_id) then
    raise exception 'A dish links to a recipe of its own account'
      using errcode = 'check_violation', table = 'dishes', constraint = 'dishes_recipe_owner_check';
  end if;
  return new;
end;
$$;
alter function app.dishes_own_recipe() owner to enduva_owner;
revoke all on function app.dishes_own_recipe() from public;

create trigger own_recipe before insert or update of recipe_id on app.dishes
  for each row execute function app.dishes_own_recipe();

insert into app.sync_entities (name)
values ('recipe'), ('dish');

-- The health-data purge after a consent withdrawal (G1.3) -------------------------------------------------------------
--
-- Dishes are health data, so app.health_data_purge_rows deletes them with the diary entries that eat them: the same
-- function as in 20261213033757_health_data_purge_security.sql, plus app.dishes. Recipes describe food, not the user,
-- and stay. Owner and grants are kept by `create or replace`.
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
  delete from app.hevy_workouts where user_id = p_user and created_at < p_before;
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
