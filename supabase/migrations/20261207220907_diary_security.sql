-- Nutrition diary (task 3.3): ownership, RLS, grants and triggers of the synced entities custom_food, diary_entry,
-- water_entry and favourite_food (ADR-0004), and their registration. Each table follows the synced-table checklist
-- (packages/db/README.md → Synced tables). Hand-written.
--
-- The API writes every client-supplied column through the sync push or the REST endpoints; the database sets the feed
-- columns. A delete sets deleted_at; only the worker's purge removes rows. Custom foods are private like every other
-- row here: the own_rows policy is the only way to read them.

-- app.custom_foods ----------------------------------------------------------------------------------------------------

alter table app.custom_foods owner to enduva_owner;
alter table app.custom_foods enable row level security;
alter table app.custom_foods force row level security;
create policy own_rows on app.custom_foods for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy worker_purge_scan on app.custom_foods for select to enduva_worker
  using ((select app.current_user_id()) is null and deleted_at < (select app.sync_retention_cutoff()));
create policy delete_expired_only on app.custom_foods as restrictive for delete to enduva_worker
  using (deleted_at < (select app.sync_retention_cutoff()));

create trigger sync_stamp before insert or update on app.custom_foods
  for each row execute function app.sync_stamp();

grant select,
  insert (id, user_id, name, brand, basis, nutrients, servings, origin),
  update (name, brand, basis, nutrients, servings, origin, deleted_at)
  on app.custom_foods to enduva_api;
grant select, delete on app.custom_foods to enduva_worker;

-- app.diary_entries ---------------------------------------------------------------------------------------------------

alter table app.diary_entries owner to enduva_owner;
alter table app.diary_entries enable row level security;
alter table app.diary_entries force row level security;
create policy own_rows on app.diary_entries for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy worker_purge_scan on app.diary_entries for select to enduva_worker
  using ((select app.current_user_id()) is null and deleted_at < (select app.sync_retention_cutoff()));
create policy delete_expired_only on app.diary_entries as restrictive for delete to enduva_worker
  using (deleted_at < (select app.sync_retention_cutoff()));

create trigger sync_stamp before insert or update on app.diary_entries
  for each row execute function app.sync_stamp();

grant select,
  insert (id, user_id, date, meal, food_source, food_ref, name, amount, amount_unit, serving_unit, serving_count,
    nutrients, source),
  update (date, meal, food_source, food_ref, name, amount, amount_unit, serving_unit, serving_count, nutrients,
    source, deleted_at)
  on app.diary_entries to enduva_api;
grant select, delete on app.diary_entries to enduva_worker;

-- app.water_entries ---------------------------------------------------------------------------------------------------

alter table app.water_entries owner to enduva_owner;
alter table app.water_entries enable row level security;
alter table app.water_entries force row level security;
create policy own_rows on app.water_entries for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy worker_purge_scan on app.water_entries for select to enduva_worker
  using ((select app.current_user_id()) is null and deleted_at < (select app.sync_retention_cutoff()));
create policy delete_expired_only on app.water_entries as restrictive for delete to enduva_worker
  using (deleted_at < (select app.sync_retention_cutoff()));

create trigger sync_stamp before insert or update on app.water_entries
  for each row execute function app.sync_stamp();

grant select,
  insert (id, user_id, date, amount_ml),
  update (date, amount_ml, deleted_at)
  on app.water_entries to enduva_api;
grant select, delete on app.water_entries to enduva_worker;

-- app.favourite_foods -------------------------------------------------------------------------------------------------

alter table app.favourite_foods owner to enduva_owner;
alter table app.favourite_foods enable row level security;
alter table app.favourite_foods force row level security;
create policy own_rows on app.favourite_foods for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy worker_purge_scan on app.favourite_foods for select to enduva_worker
  using ((select app.current_user_id()) is null and deleted_at < (select app.sync_retention_cutoff()));
create policy delete_expired_only on app.favourite_foods as restrictive for delete to enduva_worker
  using (deleted_at < (select app.sync_retention_cutoff()));

create trigger sync_stamp before insert or update on app.favourite_foods
  for each row execute function app.sync_stamp();

grant select,
  insert (id, user_id, food_source, food_ref, name),
  update (food_source, food_ref, name, deleted_at)
  on app.favourite_foods to enduva_api;
grant select, delete on app.favourite_foods to enduva_worker;

insert into app.sync_entities (name)
values ('custom_food'), ('diary_entry'), ('water_entry'), ('favourite_food');
