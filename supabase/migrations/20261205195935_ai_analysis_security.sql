-- AI usage and activity analyses (tasks 1.8, 1.9): ownership, RLS, grants and the worker's queue scan. Hand-written.

-- app.ai_usage: one row per provider call, written by the AI runner in the egress transaction (API or worker) -------

alter table app.ai_usage owner to enduva_owner;
alter table app.ai_usage enable row level security;
alter table app.ai_usage force row level security;
create policy own_rows on app.ai_usage for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

-- Append-only: a record goes with the account.
grant select, insert (user_id, feature, prompt, model_id, input_tokens, output_tokens) on app.ai_usage
  to enduva_api, enduva_worker;

-- app.activity_analyses: requested by the API (ingest, regenerate) and the import worker, worked by the worker -----

alter table app.activity_analyses owner to enduva_owner;
alter table app.activity_analyses enable row level security;
alter table app.activity_analyses force row level security;
create policy own_rows on app.activity_analyses for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
-- Acting for no user, the worker sees the pending rows only: its queue.
create policy worker_pending_scan on app.activity_analyses for select to enduva_worker
  using ((select app.current_user_id()) is null and status = 'pending');

-- A request (re)sets the row to `pending`; the worker completes it or removes it (dropped job). A deleted activity
-- removes its analysis.
grant select,
  insert (activity_id, user_id, status, requested_at),
  update (status, text, prompt, model_id, locale, requested_at, completed_at),
  delete
  on app.activity_analyses to enduva_api, enduva_worker;
