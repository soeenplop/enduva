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
