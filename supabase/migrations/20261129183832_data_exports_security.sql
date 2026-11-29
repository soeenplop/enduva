-- Data export (task 0.13c): ownership, RLS and grants of app.data_exports, and the private `exports` bucket.
-- Hand-written.
--
-- Flow: `POST /v1/me/export` (API) inserts a `pending` row; the partial unique index allows one per user. The worker
-- (src/data-export in apps/api) finds pending exports, builds each ZIP in a worker transaction for its user, uploads
-- it to `exports/<user_id>/<id>.zip` and marks the row `ready` with `expires_at`, or `failed`. `GET
-- /v1/me/export/download` streams the object through the API, never as a Supabase signed URL (02-architecture →
-- Authorisation). Once expired, the worker deletes the object and marks the row `expired`. Account deletion takes the
-- rows with the profile cascade and the objects with the Storage hook.

-- Ownership and RLS -----------------------------------------------------------------------------------------------

alter table app.data_exports owner to enduva_owner;
alter table app.data_exports enable row level security;
alter table app.data_exports force row level security;

create policy own_rows on app.data_exports for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

-- The worker finds the exports it has to build or expire across users, but only in a transaction that acts for no
-- user (withWorkerScanTx), so a job acting for one user still sees only that user's rows.
create policy worker_queue on app.data_exports for select to enduva_worker
  using (
    (select app.current_user_id()) is null
    and (status = 'pending' or (status = 'ready' and expires_at <= now()))
  );

-- Grants ----------------------------------------------------------------------------------------------------------
--
-- Nobody deletes a row: an expired export stays as history until the account goes. The API requests an export; the
-- worker records its outcome.

grant select, insert (user_id) on app.data_exports to enduva_api;
grant select, update (status, completed_at, expires_at) on app.data_exports to enduva_worker;

-- Storage ---------------------------------------------------------------------------------------------------------
--
-- Private bucket for the ZIPs, with no Storage policy, so no client role can read or write it; only the server's
-- secret key reaches it (02-architecture → Authorisation). Every bucket keeps a user's objects under `<user_id>/`,
-- which is how the export and the deletion hook find them.

insert into storage.buckets (id, name, public) values ('exports', 'exports', false) on conflict (id) do nothing;
