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

insert into app.sync_entities (name)
values ('recipe'), ('dish');
