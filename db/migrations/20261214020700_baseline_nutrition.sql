-- Nutrition diary (task 3.3): ownership, RLS, grants and triggers of the synced entities custom_food, diary_entry,
-- water_entry and favourite_food (ADR-0004). Each table follows the synced-table checklist
-- (packages/db/README.md → Synced tables).
--
-- The API writes every client-supplied column through the sync push or the REST endpoints; the database sets the feed
-- columns. A delete sets deleted_at; only the worker's purge removes rows. Custom foods are private like every other
-- row here: the own_rows policy is the only way to read them.

-- app.custom_foods ----------------------------------------------------------------------------------------------------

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

-- Body metrics (task 3.3b): ownership, RLS, grants and triggers of app.body_metrics (a synced entity, ADR-0004),
-- following the synced-table checklist (packages/db/README.md → Synced tables).
--

alter table app.body_metrics enable row level security;
alter table app.body_metrics force row level security;
create policy own_rows on app.body_metrics for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
-- A HealthKit tombstone is never purged (#471): it holds the sample's dedup key, so a later import can't bring a deleted
-- sample back. The tombstone is a small row, and the purge only removes manual ones. Its scan of expired rows doesn't
-- list HealthKit tombstones, and the restrictive delete policy keeps them even if the purge selects them.
create policy worker_purge_scan on app.body_metrics for select to enduva_worker
  using ((select app.current_user_id()) is null and deleted_at < (select app.sync_retention_cutoff())
         and source = 'manual');
create policy delete_expired_only on app.body_metrics as restrictive for delete to enduva_worker
  using (deleted_at < (select app.sync_retention_cutoff()) and source = 'manual');

create trigger sync_stamp before insert or update on app.body_metrics
  for each row execute function app.sync_stamp();

-- The API writes every client-supplied column through the sync push or the REST endpoints; the database sets the feed
-- columns. A delete sets deleted_at; only the worker's purge removes rows.
grant select,
  insert (id, user_id, kind, value, measured_at, time_zone, source, external_id),
  update (kind, value, measured_at, time_zone, source, external_id, deleted_at)
  on app.body_metrics to enduva_api;
grant select, delete on app.body_metrics to enduva_worker;

-- A value's provenance is fixed at create: an update can't change its source or HealthKit sample id. A violation is a
-- check violation, so the sync push rejects it (`constraint_violation`) and REST answers 400. The sample id compares
-- case-insensitively: the API stores new ids in lower case, older ones may be upper case (an update lower-cases them).
create function app.body_metrics_keep_provenance() returns trigger
  language plpgsql
  set search_path = pg_catalog, pg_temp
as $$
begin
  if new.source is distinct from old.source or lower(new.external_id) is distinct from lower(old.external_id) then
    raise exception 'A body metric''s source and external_id can''t change'
      using errcode = 'check_violation', table = 'body_metrics', constraint = 'body_metrics_provenance_check';
  end if;
  return new;
end;
$$;
revoke all on function app.body_metrics_keep_provenance() from public;

create trigger keep_provenance before update of source, external_id on app.body_metrics
  for each row execute function app.body_metrics_keep_provenance();

-- Nutrition goals (task 3.5): ownership, RLS, grants and triggers of app.nutrition_goals, one row per user. The API
-- writes the user's own row (REST only, not synced); the worker reads it for the data export.

alter table app.nutrition_goals enable row level security;
alter table app.nutrition_goals force row level security;
create policy own_rows on app.nutrition_goals for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

create trigger set_updated_at before update on app.nutrition_goals
  for each row execute function app.set_updated_at();

grant select,
  insert (user_id, goal, pace_kg_per_week, activity_level, protein_g_per_kg, fat_share),
  update (goal, pace_kg_per_week, activity_level, protein_g_per_kg, fat_share),
  delete
  on app.nutrition_goals to enduva_api;
grant select on app.nutrition_goals to enduva_worker;

-- Activity source of the nutrition goal and daily active energy (#496): the API writes the new goal columns, and the
-- user's own daily active kcal (REST only, not synced, only with the health_data consent); the worker reads them for
-- the data export; the account deletion removes them through the profile cascade.

grant insert (activity_source, active_energy_share, active_energy_window_days),
  update (activity_source, active_energy_share, active_energy_window_days)
  on app.nutrition_goals to enduva_api;

alter table app.daily_active_energy enable row level security;
alter table app.daily_active_energy force row level security;
create policy own_rows on app.daily_active_energy for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

create trigger set_updated_at before update on app.daily_active_energy
  for each row execute function app.set_updated_at();

-- The optional daily resting total is covered by the row policy, the health purge and the export.
grant select, insert (user_id, day, kcal, resting_kcal), update (kcal, resting_kcal) on app.daily_active_energy
  to enduva_api;
grant select on app.daily_active_energy to enduva_worker;

-- Medication periods (#488): ownership, RLS, grants and triggers of app.medication_periods. Special-category health
-- data: the API writes the user's own rows (REST only, not synced, only with the health_data consent); the worker
-- reads them for the data export; the account deletion removes them through the profile cascade.

alter table app.medication_periods enable row level security;
alter table app.medication_periods force row level security;
create policy own_rows on app.medication_periods for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

create trigger set_updated_at before update on app.medication_periods
  for each row execute function app.set_updated_at();

grant select,
  insert (user_id, substance, custom_substance, start_date, end_date, dose_amount, dose_unit, frequency, effect,
    effect_value),
  update (substance, custom_substance, start_date, end_date, dose_amount, dose_unit, frequency, effect, effect_value),
  delete
  on app.medication_periods to enduva_api;
grant select on app.medication_periods to enduva_worker;

-- AI food recognition (task 3.8a): ownership, RLS and grants of app.ai_recognitions, the worker's queue scan.
--
-- Flow: `POST /v1/ai/nutrition/recognitions` (API) inserts a `pending` row for a description, or an `awaiting_upload`
-- row and a signed upload URL for `meal-photos/<user_id>/<id>` for a photo, which `…/{id}/submit` turns `pending`.
-- The worker makes the call through the egress gate and writes the items and questions (`ready`) or fails the row.
-- `…/{id}/answers` stores the user's answers and sets the row `pending` again; the worker writes the refined items.
--
-- Claims: the worker sets `claimed_at` with an update that only matches an unclaimed pending row, so a call is sent
-- once even with two workers or after an interrupted run; the API clears it when the answers queue a new call. A
-- pending row claimed longer ago than the lease belongs to a run that stopped: the worker fails it, never resends it.

alter table app.ai_recognitions enable row level security;
alter table app.ai_recognitions force row level security;
create policy own_rows on app.ai_recognitions for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
-- Acting for no user, the worker sees the pending rows only: its queue.
create policy worker_pending_scan on app.ai_recognitions for select to enduva_worker
  using ((select app.current_user_id()) is null and status = 'pending');

-- The API creates, submits and answers a recognition; the worker writes the results. Rows go with the account
-- (profile cascade).
grant select, insert (user_id, status, photo, input_text),
  update (status, answers, error, requested_at, claimed_at, completed_at)
  on app.ai_recognitions to enduva_api;
grant select,
  update (status, items, questions, refined_items, error, locale, prompt, model_id, claimed_at, completed_at)
  on app.ai_recognitions to enduva_worker;

-- AI food recognition (task 3.8d): the client may choose a recognition's id, so a create retried after a lost
-- response returns the recognition it made instead of a second one (and a second model call). The id is still the
-- primary key: another user's id conflicts, and RLS keeps the row hidden from them.
grant insert (id) on app.ai_recognitions to enduva_api;

-- AI food recognition with dishes (#612): the API marks a recognition whose client reads dishes (`dishes = '[]'`),
-- the worker writes the dish groups of the first and the refined estimate, and the first estimate as the refinement
-- sees it.
grant insert (dishes) on app.ai_recognitions to enduva_api;
grant update (dishes, refined_dishes, estimate) on app.ai_recognitions to enduva_worker;

-- Recipes and dishes (task 3.9): ownership, RLS, grants and triggers of the synced entities recipe and dish
-- (ADR-0004), and the diary entry's new dish columns. Each table follows the synced-table
-- checklist (packages/db/README.md → Synced tables).
--
-- The worker reads both tables for the data export and purges their tombstones.

-- app.recipes ---------------------------------------------------------------------------------------------------------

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
revoke all on function app.dishes_own_recipe() from public;

create trigger own_recipe before insert or update of recipe_id on app.dishes
  for each row execute function app.dishes_own_recipe();
