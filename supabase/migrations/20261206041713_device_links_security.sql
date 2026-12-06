-- Watch link codes (task 2.8a, ADR-0005): ownership, RLS, grants, and the single-use consume function. Hand-written.
--
-- A signed-in iPhone inserts a code's SHA-256 (the database sets the two-minute expiry); the Watch, which has no
-- session yet, redeems the code through the public `POST /v1/devices/exchange`. That request acts for no user, so
-- it can only consume a code through app.consume_device_link(). Registering the Watch's new session then deletes the
-- row as the user; signing out on the iPhone deletes the user's rows first, so a code consumed but not yet registered
-- can't register a Watch after the sign-out has revoked the user's devices (ADR-0005 → Revocation).

alter table app.device_links owner to enduva_owner;
alter table app.device_links enable row level security;
alter table app.device_links force row level security;
create policy own_rows on app.device_links for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

-- No UPDATE grant: only the consume function marks a code used, and a code can't be extended. `expires_at`,
-- `consumed_at` and `created_at` always start at their defaults.
grant select, insert (user_id, code_hash), delete on app.device_links to enduva_api;
grant select on app.device_links to enduva_worker;

-- Consume ------------------------------------------------------------------------------------------------------------
--
-- Owned by the migration role (postgres, SECURITY DEFINER), like app.public_activity_share(): it must find a code
-- across users without widening any policy for enduva_api, and read the account's email and status in auth.users
-- (the API mints the Watch's session with Auth's admin magic-link flow, which needs the email). One statement:
--   * marks the code consumed only if it is unconsumed and unexpired, so a code works once even under concurrent
--     exchanges (the row lock serialises them; the loser sees `consumed_at` set and gets nothing);
--   * returns the link and the user only if the account is active: not deleted, not banned, no deletion requested.
--     A code of an inactive account is still used up.
-- It deletes nothing: the API removes a user's old codes when it creates a new one, and on sign-out.
-- Returns NULL for an unknown, used, expired or inactive code, without saying which.

create function app.consume_device_link(p_code_hash pg_catalog.text) returns pg_catalog.jsonb
  language sql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
    with consumed as (
      update app.device_links l set consumed_at = pg_catalog.now()
      where l.code_hash operator(pg_catalog.=) p_code_hash
        and l.consumed_at is null
        and l.expires_at operator(pg_catalog.>) pg_catalog.now()
      returning l.id, l.user_id
    )
    select pg_catalog.jsonb_build_object('linkId', c.id, 'userId', c.user_id, 'email', u.email)
    from consumed c
    join auth.users u on u.id operator(pg_catalog.=) c.user_id
    where u.deleted_at is null
      and u.email is not null
      and (u.banned_until is null or u.banned_until operator(pg_catalog.<=) pg_catalog.now())
      and not exists (select from app.account_deletions d where d.user_id operator(pg_catalog.=) c.user_id)
  $$;

revoke all on function app.consume_device_link(pg_catalog.text) from public;
grant execute on function app.consume_device_link(pg_catalog.text) to enduva_api;
