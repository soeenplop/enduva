-- Watch registration and sign-out (task 2.8a, ADR-0005 → Revocation). Hand-written.
--
-- Two gaps remained after app.consume_device_link() checked the issuing iPhone session: the iPhone could sign out at
-- Auth while the API was minting the Watch's session, and between the iPhone's revoke-all and its Auth logout the same
-- iPhone session could still create a code and complete a link. Both functions are owned by the migration role
-- (postgres, SECURITY DEFINER), like app.auth_session_active(): only it may read and write auth.sessions.

-- Registering a Watch ------------------------------------------------------------------------------------------------
--
-- The API calls this in the registration transaction, under the account-status and device locks, with the consumed
-- code's `auth_session_id`. True only if that iPhone session still exists for the transaction's user and hasn't
-- expired, the user isn't deleted or banned, and no deletion was requested. It takes a KEY SHARE lock on the session
-- row, so an Auth logout of that session (a DELETE) waits until the registration has committed, and the Watch is then
-- registered before the sign-out like any earlier one; a logout that came first makes it false. Refreshes (UPDATEs of
-- non-key columns) aren't blocked.

create function app.lock_device_link_issuer(p_session_id pg_catalog.uuid) returns pg_catalog.bool
  language sql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select coalesce((
      select true
      from auth.sessions s
      join auth.users u on u.id operator(pg_catalog.=) s.user_id
      where s.id operator(pg_catalog.=) p_session_id
        and u.id operator(pg_catalog.=) app.current_user_id()
        and u.deleted_at is null
        and (u.banned_until is null or u.banned_until operator(pg_catalog.<=) pg_catalog.now())
        and (s.not_after is null or s.not_after operator(pg_catalog.>) pg_catalog.now())
        and not exists (select from app.account_deletions d where d.user_id operator(pg_catalog.=) u.id)
      for key share of s
    ), false)
  $$;

revoke all on function app.lock_device_link_issuer(pg_catalog.uuid) from public;
grant execute on function app.lock_device_link_issuer(pg_catalog.uuid) to enduva_api;

-- Signing out --------------------------------------------------------------------------------------------------------
--
-- `POST /v1/devices/revoke-all` is the iPhone's sign-out: it also ends the calling session at Auth, in the same
-- transaction as the revocation. From the commit on, that session can't create a code (the session check answers
-- 401), and a code it created earlier can't be consumed or registered, so nothing can link between the revoke-all and
-- the iPhone's Auth logout, which then has nothing left to end. Deletes only the session named in the request's
-- verified claims, and only for the transaction's user.

create function app.end_current_session() returns void
  language sql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
    delete from auth.sessions s
    where s.user_id operator(pg_catalog.=) app.current_user_id()
      and s.id operator(pg_catalog.=) (
        nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::pg_catalog.jsonb
          operator(pg_catalog.->>) 'session_id'
      )::pg_catalog.uuid
  $$;

revoke all on function app.end_current_session() from public;
grant execute on function app.end_current_session() to enduva_api;
