-- Training plans (task 4.1, ADR-0009): ownership, RLS, grants and triggers of app.training_plans and
-- app.planned_sessions. REST only, not synced: the API writes the user's own rows. The worker reads them for the data
-- export and links or unlinks a session's completion when one of its jobs writes an activity or workout (file import,
-- Hevy sync). The account deletion removes them through the profile cascade.

-- app.training_plans ----------------------------------------------------------------------------------------------

alter table app.training_plans enable row level security;
alter table app.training_plans force row level security;
create policy own_rows on app.training_plans for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

create trigger set_updated_at before update on app.training_plans
  for each row execute function app.set_updated_at();

grant select,
  insert (user_id, name, goal, focus, source, start_date, end_date),
  update (name, goal, focus, status, start_date, end_date),
  delete
  on app.training_plans to enduva_api;
grant select on app.training_plans to enduva_worker;

-- app.planned_sessions --------------------------------------------------------------------------------------------

alter table app.planned_sessions enable row level security;
alter table app.planned_sessions force row level security;
create policy own_rows on app.planned_sessions for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

create trigger set_updated_at before update on app.planned_sessions
  for each row execute function app.set_updated_at();

grant select,
  insert (user_id, plan_id, date, sort_order, kind, sport, title, notes, targets, routine_id),
  update (date, original_date, sort_order, sport, title, notes, targets, routine_id, status, completed_activity_id,
    completed_workout_id, completion_source),
  delete
  on app.planned_sessions to enduva_api;
-- Completion matching in the worker's jobs only links and unlinks: a row it writes is linked (`done` with a link) or
-- open without one, never `skipped` or done without a link.
create policy worker_link_only on app.planned_sessions as restrictive for update to enduva_worker
  using (true)
  with check ((completion_source is null) = (status in ('planned', 'moved')));
grant select,
  update (status, completed_activity_id, completed_workout_id, completion_source)
  on app.planned_sessions to enduva_worker;

-- AI plan generation (task 4.2): the API inserts generated plans with their prompt and model. Both are set once on
-- insert and never updated.

grant insert (ai_prompt, ai_model) on app.training_plans to enduva_api;

-- The coach changes training plans (#86 phase 3, ADR-0011). Undoing a delete puts the same rows back, so links to them
-- and older changes keep working: the API may insert a row's id and state. `created_at` stays the database's. A planned
-- session can change its kind, e.g. from a run to a rest day. Row-level security still limits both tables to the user's
-- own rows.

grant insert (id, status) on app.training_plans to enduva_api;
grant insert (id, original_date, status, completed_activity_id, completed_workout_id, completion_source),
  update (kind)
  on app.planned_sessions to enduva_api;
