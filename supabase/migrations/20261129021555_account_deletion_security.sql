-- Account deletion (task 0.13b): ownership, RLS and grants of the deletion log, and the session check that refuses an
-- account as soon as its deletion is requested. Hand-written.
--
-- Flow: `DELETE /v1/me` (API) inserts the user's row into app.account_deletions and revokes their devices, in the
-- request transaction. From that commit on, app.auth_session_active() is false for the user, so no request passes,
-- and the worker (src/account-deletion in apps/api) purges the account: it cancels the user's queued jobs, deletes
-- their Storage objects and rows, hard-deletes the Auth user and stamps `completed_at`. The Auth user goes last: its
-- foreign-key cascade also removes a profile that a first request inserted just before the deletion was requested
-- and committed after the purge (ADR-0002 → Session check).

-- Ownership and RLS -----------------------------------------------------------------------------------------------

alter table app.account_deletions owner to enduva_owner;
alter table app.account_deletions enable row level security;
alter table app.account_deletions force row level security;

create policy own_rows on app.account_deletions for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

-- The worker finds the deletions it still has to run across users. It sees only the user IDs of pending deletions;
-- the purge itself runs per user in withWorkerTx.
create policy pending on app.account_deletions for select to enduva_worker
  using (completed_at is null);

-- Grants ----------------------------------------------------------------------------------------------------------
--
-- Append-only: nobody deletes a row. The API records the request (`requested_at` is stamped by the default); the
-- worker marks it complete.

grant insert (user_id) on app.account_deletions to enduva_api;
grant select, update (completed_at) on app.account_deletions to enduva_worker;

-- Session check -----------------------------------------------------------------------------------------------------
--
-- Same function as in 20261127182543_auth_session_check.sql (owner postgres, SECURITY DEFINER, same search path and
-- grants, which `create or replace` keeps), plus: no deletion has been requested for the user. postgres bypasses RLS,
-- so the function sees every row of the log.

create or replace function app.auth_session_active() returns pg_catalog.bool
  language sql
  stable
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select exists (
      select
      from auth.users u
      join auth.sessions s on s.user_id operator(pg_catalog.=) u.id
      where u.id operator(pg_catalog.=) app.current_user_id()
        and s.id operator(pg_catalog.=) (
          nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::pg_catalog.jsonb
            operator(pg_catalog.->>) 'session_id'
        )::pg_catalog.uuid
        and u.deleted_at is null
        and (u.banned_until is null or u.banned_until operator(pg_catalog.<=) pg_catalog.now())
        and (s.not_after is null or s.not_after operator(pg_catalog.>) pg_catalog.now())
        and not exists (
          select from app.account_deletions d where d.user_id operator(pg_catalog.=) u.id
        )
    )
  $$;
