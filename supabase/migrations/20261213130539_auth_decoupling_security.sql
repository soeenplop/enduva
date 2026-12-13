-- Decoupling from Supabase's `auth` schema, expand step (ADR-0010 → Delivery, PR 2). Hand-written.
--
-- Adds what the API and the worker use instead of reading `auth.users`, `auth.sessions` and `auth.identities`: ended
-- sessions, operator suspensions, the Watch sessions' refresh tokens for ending them at Auth, the issued-at cutoff
-- after a restore, the share-owner lookup and the account ID list for the Auth reconciliation. Every existing
-- function and the `end_revoked_device_session` trigger stay, so the API before this change keeps working during the
-- rollout and after a rollback; the cutover drops them (ADR-0010 → Migrations and tooling).

-- Ownership and RLS -------------------------------------------------------------------------------------------------

alter table app.ended_sessions owner to enduva_owner;
alter table app.account_suspensions owner to enduva_owner;
alter table app.device_session_secrets owner to enduva_owner;
alter table app.auth_cutoff owner to enduva_owner;

alter table app.ended_sessions enable row level security;
alter table app.ended_sessions force row level security;
alter table app.account_suspensions enable row level security;
alter table app.account_suspensions force row level security;
alter table app.device_session_secrets enable row level security;
alter table app.device_session_secrets force row level security;
alter table app.auth_cutoff enable row level security;
alter table app.auth_cutoff force row level security;

create policy own_rows on app.ended_sessions for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

create policy own_rows on app.account_suspensions for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

create policy own_rows on app.device_session_secrets for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

-- The worker finds the Watch sessions it still has to end at Auth across users; it then acts per user.
create policy pending_end on app.device_session_secrets for select to enduva_worker
  using (end_requested_at is not null);

-- The cutoff is global, not a user's row: every API transaction reads it. Nobody but the migration role writes it.
create policy read_cutoff on app.auth_cutoff for select to enduva_api
  using (true);

create trigger set_updated_at before update on app.device_session_secrets
  for each row execute function app.set_updated_at();

-- Grants ------------------------------------------------------------------------------------------------------------
--
-- ended_sessions: the API records the calling session of a revoke-all; the worker re-applies sessions from the Auth
-- revocation mirror (reconciliation). Nobody updates or deletes; rows go with the profile cascade.
grant select, insert (session_id, user_id) on app.ended_sessions to enduva_api, enduva_worker;

-- account_suspensions: written by the ops command as the worker, read by the session check.
grant select on app.account_suspensions to enduva_api;
grant select, insert (user_id) on app.account_suspensions to enduva_worker;

-- device_session_secrets: the API stores the token when it registers a Watch; revoking a device stamps
-- `end_requested_at` (trigger below, as the revoking role); the worker ends the session, keeps a rotated token and
-- deletes the row when done.
grant select (device_id, end_requested_at), insert (device_id, user_id, auth_session_id, refresh_token_ciphertext),
  update (end_requested_at)
  on app.device_session_secrets to enduva_api;
grant select, update (refresh_token_ciphertext, end_requested_at), delete on app.device_session_secrets
  to enduva_worker;

grant select on app.auth_cutoff to enduva_api;

-- Ending a revoked device's session ---------------------------------------------------------------------------------
--
-- Revoking a device stamps its stored refresh token for the worker, in the revoking transaction and as the revoking
-- role (API or worker), so the request is as durable as the revocation. Runs alongside end_revoked_device_session,
-- which still deletes the session row at Auth on today's stack.

set role enduva_owner;

create function app.request_device_session_end() returns trigger
  language plpgsql
  set search_path = pg_catalog, pg_temp
  as $$
begin
  update app.device_session_secrets s set end_requested_at = pg_catalog.now()
  where s.device_id operator(pg_catalog.=) new.id
    and s.end_requested_at is null;
  return null;
end
$$;

revoke all on function app.request_device_session_end() from public;

reset role;

create trigger request_device_session_end after update of revoked_at on app.devices
  for each row when (old.revoked_at is null and new.revoked_at is not null)
  execute function app.request_device_session_end();

-- Share owner --------------------------------------------------------------------------------------------------------
--
-- The owner of a share token, so the public share endpoint can check the owner at Auth before it serves anything
-- (ADR-0010 → Public shares). Owned by the migration role (SECURITY DEFINER) like app.public_activity_share(): it
-- finds a share across users without widening any policy for enduva_api. Returns NULL for an unknown token.

create function app.activity_share_owner(p_token pg_catalog.text) returns pg_catalog.uuid
  language sql
  stable
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select sh.user_id from app.activity_shares sh where sh.token operator(pg_catalog.=) p_token limit 1
  $$;

revoke all on function app.activity_share_owner(pg_catalog.text) from public;
grant execute on function app.activity_share_owner(pg_catalog.text) to enduva_api;

-- Account IDs --------------------------------------------------------------------------------------------------------
--
-- The user IDs of every active account (a profile, no deletion row), for the Auth reconciliation (ADR-0010): an active
-- account whose Auth user is gone gets its deletion recorded. Accounts already being deleted are left out, so purged
-- accounts never count as missing. Only IDs leave the function; the worker then acts per user. Owned by the migration
-- role (SECURITY DEFINER), like app.due_health_data_purges().

create function app.active_account_user_ids() returns setof pg_catalog.uuid
  language sql
  stable
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select p.user_id from app.profiles p
    where not exists (select from app.account_deletions d where d.user_id = p.user_id)
  $$;

revoke all on function app.active_account_user_ids() from public;
grant execute on function app.active_account_user_ids() to enduva_worker;
