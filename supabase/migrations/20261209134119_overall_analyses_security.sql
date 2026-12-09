-- The overall AI analysis (#520): ownership, RLS and grants of app.overall_analyses and the worker's queue scan.
-- Hand-written.
--
-- Flow: `POST /v1/ai/overall-analyses` (API) inserts a `pending` row (at most one per user, a partial unique index)
-- and removes the user's `failed` ones. The worker builds the context and makes the call through the egress gate,
-- then writes the output (`ready`), marks the row `failed`, or removes it when the gate refuses (dropped job). Ready
-- rows are the versions: kept until the account is deleted (profile cascade), like the activity analyses.

alter table app.overall_analyses owner to enduva_owner;
alter table app.overall_analyses enable row level security;
alter table app.overall_analyses force row level security;
create policy own_rows on app.overall_analyses for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
-- Acting for no user, the worker sees the pending rows only: its queue.
create policy worker_pending_scan on app.overall_analyses for select to enduva_worker
  using ((select app.current_user_id()) is null and status = 'pending');

grant select, insert (user_id, status), delete on app.overall_analyses to enduva_api;
grant select, update (status, input_summary, output, locale, prompt, model_id, completed_at), delete
  on app.overall_analyses to enduva_worker;
