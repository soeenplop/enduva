-- The coach chat (#86, ADR-0011): ownership, RLS and grants of app.coach_messages and app.coach_changes, and their
-- place in the health-data purge. Hand-written.
--
-- Flow: `POST /v1/ai/coach/messages` (API) stores the user's message and the coach's answer, and a change row for
-- every write a tool made in that turn. `POST /v1/ai/coach/changes/{id}/undo` marks a change undone and moves the
-- recorded version of the rows it restored on in the older changes that end where it began (ADR-0011).
-- `DELETE /v1/ai/coach/messages` deletes the thread; the changes cascade, the writes they made stay. The worker reads
-- both tables for the data export only.

alter table app.coach_messages owner to enduva_owner;
alter table app.coach_messages enable row level security;
alter table app.coach_messages force row level security;
create policy own_rows on app.coach_messages for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

grant select, insert (user_id, sender, text, tools, prompt, model_id, nutrition), delete on app.coach_messages to enduva_api;
grant select on app.coach_messages to enduva_worker;

alter table app.coach_changes owner to enduva_owner;
alter table app.coach_changes enable row level security;
alter table app.coach_changes force row level security;
create policy own_rows on app.coach_changes for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

grant select, insert (user_id, message_id, tool, card, rows), update (undone_at, rows), delete
  on app.coach_changes to enduva_api;
grant select on app.coach_changes to enduva_worker;

-- The health-data purge after a consent withdrawal (G1.3) -------------------------------------------------------------
--
-- The coach thread quotes diary data, so app.health_data_purge_rows deletes the messages written before the cutoff
-- (their changes cascade): the same function as in 20261213104500_recipes_dishes_security.sql, plus
-- app.coach_messages. Owner and grants are kept by `create or replace`.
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
  delete from app.coach_messages where user_id = p_user and created_at < p_before;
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
