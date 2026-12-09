-- Strength workout analyses (#520): ownership, RLS, grants and the worker's queue scan, like app.activity_analyses.
-- Hand-written.

alter table app.workout_analyses owner to enduva_owner;
alter table app.workout_analyses enable row level security;
alter table app.workout_analyses force row level security;
create policy own_rows on app.workout_analyses for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
-- Acting for no user, the worker sees the pending rows only: its queue.
create policy worker_pending_scan on app.workout_analyses for select to enduva_worker
  using ((select app.current_user_id()) is null and status = 'pending');

-- A request (re)sets the row to `pending`; the worker completes it or removes it (dropped job). A deleted workout
-- removes its analysis.
grant select,
  insert (workout_id, user_id, status, requested_at),
  update (status, text, prompt, model_id, locale, requested_at, completed_at),
  delete
  on app.workout_analyses to enduva_api, enduva_worker;
