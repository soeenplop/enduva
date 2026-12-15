-- Account tables, identity and the shared triggers (ADR-0002, ADR-0010).
--
-- Baseline of the rewritten history (ADR-0010 → Migrations and tooling): the result of the migrations that ran on
-- Supabase until December 2026, regrouped by topic, without the `auth` couplings. Roles, memberships, schemas and
-- default privileges are in db/bootstrap.sql. The runner (packages/db/src/migrate.ts) starts every migration as
-- `enduva_owner`.
--
-- Rules for every table in `app` (checked by packages/db/test/integration/catalog.test.ts):
--   * owned by enduva_owner, RLS enabled and forced;
--   * RLS decides *whose* rows (user_id = app.current_user_id()), GRANTs decide *which operations*;
--   * nothing is granted to public.
--
-- SECURITY DEFINER functions that act across users are created and owned by `enduva_definer` (BYPASSRLS, no login, owns
-- no table): `set role enduva_definer` before one, `set role enduva_owner` after it. The table privileges such a
-- function needs are granted to enduva_definer next to it. Each one filters by user itself, sets
-- `search_path = pg_catalog, pg_temp` and schema-qualifies every name, and EXECUTE goes to the runtime role that
-- calls it.

-- Identity --------------------------------------------------------------------------------------------------------

-- The user a transaction acts for: the `sub` of the verified JWT claims that withUserTx/withWorkerTx set with
-- `set_config('request.jwt.claims', …, true)`. NULL when unset, so policies then match no row. A `sub` that
-- isn't a UUID fails the cast and with it the query.
--
-- Search path: an empty `search_path` still looks up types in the session's temporary schema first, so a caller could
-- shadow `uuid` or `jsonb` with a temporary domain. Every function on a SECURITY DEFINER function's call path therefore
-- sets `search_path = pg_catalog, pg_temp` (pg_temp last; functions and operators are never looked up there) and
-- schema-qualifies its types, functions and operators. The catalog test pins the paths and that temporary types can't
-- shadow these casts.
create function app.current_user_id() returns pg_catalog.uuid
  language sql
  stable
  set search_path = pg_catalog, pg_temp
  as $$
    select nullif(
      nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::pg_catalog.jsonb
        operator(pg_catalog.->>) 'sub',
      ''
    )::pg_catalog.uuid
  $$;

revoke all on function app.current_user_id() from public;
grant execute on function app.current_user_id() to enduva_api, enduva_worker, enduva_definer;

-- Triggers --------------------------------------------------------------------------------------------------------

create function app.set_updated_at() returns trigger
  language plpgsql
  set search_path = ''
  as $$
begin
  new.updated_at := now();
  return new;
end
$$;

create function app.bump_version() returns trigger
  language plpgsql
  set search_path = ''
  as $$
begin
  new.version := old.version + 1;
  return new;
end
$$;

-- Revocation is one-way, for every role: once `revoked_at` is set it never changes again, so a stale or replayed
-- write can't make withdrawn consent or a revoked device active again, or move the revocation time. The database
-- stamps the revocation time itself. Granting consent again inserts a new row; the revoked rows stay until the
-- account is deleted (the cascade from `profiles` is the only way they go, see the grants below).
--
-- The stamp is `clock_timestamp()`, the moment the revoking UPDATE runs, not `now()`. `now()` is the start of the
-- revoking transaction, and under READ COMMITTED that transaction can see a row that was granted and committed after
-- it began; stamping `now()` would then put `revoked_at` before `granted_at` and the check constraint would reject a
-- valid revocation. The row was committed before the UPDATE could see it, so `clock_timestamp()` is already later than
-- its start time; `greatest()` with the column named by the trigger argument (`granted_at`, `created_at`) keeps
-- `revoked_at` at or after it even if the wall clock steps back, so a revocation never fails on ordering.
--
-- After a restore, the privacy-log replay re-applies a consent withdrawal that the restored database doesn't have.
-- Stamped at replay time, the withdrawal would restart the 30-day grace period after which withdrawn health data is
-- purged (02-architecture → health-data consent). So a transaction may name the logged time in the
-- transaction-local setting `app.revoked_at`, and the revocation is stamped with it instead of the clock.
--
-- Revocation still stays one-way, and the time stays
-- between the row's start (`granted_at`/`created_at`) and the moment of the UPDATE. A named time can only move a
-- revocation earlier (never later than the clock), which ends consent sooner, never later; one before the row's start
-- (a restored row granted after the logged withdrawal, e.g. clocks of two servers) becomes that start. Without the
-- setting, nothing changes.
--
-- Likewise a grant may name its logged time in `app.granted_at`, never later than now: when the backup holds an older
-- withdrawal and the user granted again and withdrew after the backup, the replay restores that later period as a row
-- of its own, so the latest withdrawal on record is the one that began the current withdrawn state.
create function app.keep_revocation() returns trigger
  language plpgsql
  set search_path = ''
  as $$
declare
  named timestamptz := nullif(pg_catalog.current_setting('app.revoked_at', true), '')::timestamptz;
begin
  if old.revoked_at is not null then
    if new.revoked_at is distinct from old.revoked_at then
      raise exception 'A revoked row in %.% stays revoked', tg_table_schema, tg_table_name
        using errcode = 'check_violation', hint = 'Insert a new row instead.';
    end if;
  elsif new.revoked_at is not null then
    new.revoked_at := greatest(
      least(coalesce(named, clock_timestamp()), clock_timestamp()),
      (to_jsonb(old) ->> tg_argv[0])::timestamptz
    );
  end if;
  return new;
end
$$;

create function app.consent_grant_time() returns trigger
  language plpgsql
  set search_path = ''
  as $$
declare
  named timestamptz := nullif(pg_catalog.current_setting('app.granted_at', true), '')::timestamptz;
begin
  if named is not null then
    new.granted_at := least(named, clock_timestamp());
  end if;
  return new;
end
$$;

revoke all on function app.set_updated_at() from public;
revoke all on function app.bump_version() from public;
revoke all on function app.keep_revocation() from public;
revoke all on function app.consent_grant_time() from public;

create trigger set_updated_at before update on app.profiles for each row execute function app.set_updated_at();
create trigger bump_version before update on app.profiles for each row execute function app.bump_version();
create trigger set_updated_at before update on app.user_settings for each row execute function app.set_updated_at();
create trigger bump_version before update on app.user_settings for each row execute function app.bump_version();
create trigger set_updated_at before update on app.entitlements for each row execute function app.set_updated_at();
create trigger set_updated_at before update on app.devices for each row execute function app.set_updated_at();
create trigger keep_revocation before update on app.consents for each row execute function app.keep_revocation('granted_at');
create trigger consent_grant_time before insert on app.consents for each row execute function app.consent_grant_time();
create trigger keep_revocation before update on app.devices for each row execute function app.keep_revocation('created_at');

-- Ownership and RLS -----------------------------------------------------------------------------------------------

alter table app.profiles enable row level security;
alter table app.profiles force row level security;
alter table app.user_settings enable row level security;
alter table app.user_settings force row level security;
alter table app.entitlements enable row level security;
alter table app.entitlements force row level security;
alter table app.consents enable row level security;
alter table app.consents force row level security;
alter table app.devices enable row level security;
alter table app.devices force row level security;

create policy own_rows on app.profiles for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy own_rows on app.user_settings for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy own_rows on app.entitlements for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy own_rows on app.consents for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy own_rows on app.devices for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

-- Grants ----------------------------------------------------------------------------------------------------------
--
-- Least privilege, column by column. Server-maintained columns (`id`, `version`, `created_at`, `updated_at`,
-- `granted_at`, `revoked_at` on insert) are never in an INSERT grant, so they always start at their defaults.
-- `role` is in no grant at all: profiles start as `user`, and only an operator makes an admin (02-architecture →
-- Authentication). Nothing but the account-deletion cascade from `profiles` deletes consent or device history.

-- Request path: reads its own account, creates its profile, settings, consents and devices, and edits the
-- user-editable columns. It never deletes (account deletion is a job) and never writes entitlements.
grant select on app.profiles, app.user_settings, app.entitlements, app.consents, app.devices to enduva_api;
grant insert (user_id, display_name, avatar_path, birth_date, sex, height_cm, locale, time_zone,
    onboarding_completed_at),
  update (display_name, avatar_path, birth_date, sex, height_cm, locale, time_zone, onboarding_completed_at)
  on app.profiles to enduva_api;
grant insert (user_id, theme, week_start, notification_prefs, health_sync),
  update (theme, week_start, notification_prefs, health_sync)
  on app.user_settings to enduva_api;
grant insert (user_id, purpose, consent_version), update (revoked_at) on app.consents to enduva_api;
grant insert (user_id, kind, name, auth_session_id, last_seen_at), update (name, last_seen_at, revoked_at)
  on app.devices to enduva_api;

-- Jobs: delete accounts (the cascade takes every account table with it), maintain entitlements (store
-- notifications), revoke consents and devices, and edit what the request path may edit. Still limited to the
-- job's user by RLS.
grant select on app.profiles, app.user_settings, app.entitlements, app.consents, app.devices to enduva_worker;
grant update (display_name, avatar_path, birth_date, sex, height_cm, locale, time_zone, onboarding_completed_at),
  delete
  on app.profiles to enduva_worker;
grant update (theme, week_start, notification_prefs, health_sync) on app.user_settings to enduva_worker;
grant insert (user_id, tier, source, external_id, valid_from, valid_until), update (tier, valid_from, valid_until)
  on app.entitlements to enduva_worker;
grant update (revoked_at) on app.consents to enduva_worker;
grant update (last_seen_at, revoked_at) on app.devices to enduva_worker;

-- Onboarding and consent (task 0.13a): grants for the new columns.
--
-- The API records where a consent was granted or withdrawn (`granted_source`, `revoked_source`) and lets the user
-- edit their onboarding goals. The worker may edit goals like the other user-editable profile columns. Consent rows
-- still go only with the account (the cascade from `profiles` in the account purge).

grant insert (granted_source), update (revoked_source) on app.consents to enduva_api;
grant insert (goals), update (goals) on app.profiles to enduva_api;
grant update (food_search) on app.profiles to enduva_api;
grant update (goals) on app.profiles to enduva_worker;

-- When the user chose the profile's language (#517).
--
-- A profile gets the column default `de` on creation, which nobody chose. The API stamps `locale_set_at` whenever a
-- `PATCH /v1/me` sets `locale` (the web's onboarding and language switch), and clients apply the profile's language
-- only once it is set.

grant update (locale_set_at) on app.profiles to enduva_api, enduva_worker;

-- Account deletion (task 0.13b): ownership, RLS and grants of the deletion log.
--
-- Flow: `DELETE /v1/me` (API) inserts the user's row into app.account_deletions and revokes their devices, in the
-- request transaction. From that commit on the session check refuses the user, so no request passes,
-- and the worker (src/account-deletion in apps/api) purges the account: it cancels the user's queued jobs, deletes
-- their Storage objects and rows, hard-deletes the Auth user and stamps `completed_at`. The Auth user goes last. A
-- first request that races the deletion is serialised by the account lock (ADR-0010 → Account lock).

-- Ownership and RLS -----------------------------------------------------------------------------------------------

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

-- Account deletion (task 0.13b): the API may read its own user's row of the deletion log.
--
-- The purge cascades away the user's devices, and with them the `device_revoked` answer that tells a client to wipe
-- its local data. A device that was offline during the deletion would then get a generic 401 and keep the data. The
-- log row stays, so the session check answers `device_revoked` for every token of a deleted account instead. RLS
-- (`own_rows`) limits the read to the token's own user.

grant select on app.account_deletions to enduva_api;

-- The worker records a deletion it finds at Auth, or the privacy-log replay finds in the log, as `DELETE /v1/me` would
-- have (apps/api src/account-deletion). Still for the job's user only (the `own_rows` policy), and only `user_id`:
-- `requested_at` keeps its default and `completed_at` is set by the purge.
grant insert (user_id) on app.account_deletions to enduva_worker;

-- Data export (task 0.13c): ownership, RLS and grants of app.data_exports.
--
--
-- Flow: `POST /v1/me/export` (API) inserts a `pending` row; the partial unique index allows one per user. The worker
-- (src/data-export in apps/api) finds pending exports, builds each ZIP in a worker transaction for its user, uploads
-- it to `exports/<user_id>/<id>.zip` and marks the row `ready` with `expires_at`, or `failed`. `GET
-- /v1/me/export/download` streams the object through the API, never as a Supabase signed URL (02-architecture →
-- Authorisation). Once expired, the worker deletes the object and marks the row `expired`. Account deletion takes the
-- rows with the profile cascade and the objects with the Storage hook.

-- Ownership and RLS -----------------------------------------------------------------------------------------------

alter table app.data_exports enable row level security;
alter table app.data_exports force row level security;

create policy own_rows on app.data_exports for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

-- The worker finds the exports it has to build or expire across users, but only in a transaction that acts for no
-- user (withWorkerScanTx), so a job acting for one user still sees only that user's rows.
--
-- A build can fail after Storage already kept the upload (the ready update failed, or the upload answered too late).
-- The worker then marks the export `failed` with `expires_at = now()`: "remove its object". The scan picks it up like an
-- overdue ready export, deletes `exports/<user_id>/<id>.zip` and clears `expires_at`, so a failed cleanup is retried
-- on the next run and no ZIP with account data is left behind.
create policy worker_queue on app.data_exports for select to enduva_worker
  using (
    (select app.current_user_id()) is null
    and (status = 'pending' or (status in ('ready', 'failed') and expires_at <= now()))
  );

-- Grants ----------------------------------------------------------------------------------------------------------
--
-- Nobody deletes a row: an expired export stays as history until the account goes. The API requests an export; the
-- worker records its outcome.

grant select, insert (user_id) on app.data_exports to enduva_api;
grant select, update (status, completed_at, expires_at) on app.data_exports to enduva_worker;

-- Sign in with Apple tokens (task 0.14): ownership, RLS, grants and the updated_at trigger of app.apple_tokens.
--
--
-- Flow: the API exchanges an Apple authorization code (iOS sign-in, web re-auth) or checks the provider refresh token
-- of a web sign-in, encrypts the refresh token and upserts it for (user, client ID). Account deletion: the worker
-- reads the user's tokens, revokes each with Apple under its own client ID, and the profile cascade removes them.
-- The data export lists the rows without the ciphertext (src/data-export in apps/api).

-- Ownership and RLS -----------------------------------------------------------------------------------------------

alter table app.apple_tokens enable row level security;
alter table app.apple_tokens force row level security;

create policy own_rows on app.apple_tokens for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

create trigger set_updated_at before update on app.apple_tokens
  for each row execute function app.set_updated_at();

-- Grants ----------------------------------------------------------------------------------------------------------
--
-- The API stores and replaces a token (an upsert needs select for the conflict check) and reads which client IDs
-- have one. The worker reads the tokens to revoke them; rows go with the profile cascade.

grant select, insert (user_id, client_id, refresh_token_ciphertext),
  update (refresh_token_ciphertext) on app.apple_tokens to enduva_api;
grant select on app.apple_tokens to enduva_worker;

-- Session state of our own (ADR-0010 → Session check).
--
-- What the API and the worker use instead of Supabase's `auth` schema: ended sessions, operator suspensions, the Watch
-- sessions' refresh tokens for ending them at Auth, the issued-at cutoff after a restore, the share-owner lookup and the
-- account ID list for the Auth reconciliation.

-- Ownership and RLS -------------------------------------------------------------------------------------------------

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

-- The cutoff is global, not a user's row: every API transaction reads it. Only an operator
-- writes it (the restore runbook).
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
-- role (API or worker), so the request is as durable as the revocation.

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

create trigger request_device_session_end after update of revoked_at on app.devices
  for each row when (old.revoked_at is null and new.revoked_at is not null)
  execute function app.request_device_session_end();

-- Share owner --------------------------------------------------------------------------------------------------------
--
-- The owner of a share token, so the public share endpoint can check the owner at Auth before it serves anything
-- (ADR-0010 → Public shares). Owned by enduva_definer (SECURITY DEFINER) like app.public_activity_share(): it
-- finds a share across users without widening any policy for enduva_api. Returns NULL for an unknown token.

grant select on app.activity_shares to enduva_definer;

set role enduva_definer;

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

set role enduva_owner;

-- Account IDs --------------------------------------------------------------------------------------------------------
--
-- The user IDs of every active account (a profile, no deletion row), for the Auth reconciliation (ADR-0010): an active
-- account whose Auth user is gone gets its deletion recorded. Accounts already being deleted are left out, so purged
-- accounts never count as missing. Only IDs leave the function; the worker then acts per user. Owned by
-- enduva_definer, like app.due_health_data_purges().

grant select on app.profiles, app.account_deletions to enduva_definer;

set role enduva_definer;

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

set role enduva_owner;

-- Watch link codes (task 2.8a, ADR-0005): ownership, RLS, grants and the single-use consume
-- function.
--
-- A signed-in iPhone inserts a code's SHA-256 and its own Auth session ID (the database sets the two-minute expiry);
-- the Watch, which has no session yet, redeems the code through the public `POST /v1/devices/exchange`. That request
-- acts for no user, so it can only consume a code through app.consume_device_link(). Registering the Watch's new
-- session then deletes the row as the user; signing out on the iPhone deletes the user's rows first, so a code
-- consumed but not yet registered can't register a Watch after the sign-out has revoked the user's devices
-- (ADR-0005 → Revocation). The API serialises creating codes, registering and revoking per account.

alter table app.device_links enable row level security;
alter table app.device_links force row level security;
create policy own_rows on app.device_links for all to enduva_api
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

-- No UPDATE grant: only the consume function marks a code used, and a code can't be extended. `expires_at`,
-- `consumed_at` and `created_at` always start at their defaults; the API sets `auth_session_id` from the verified
-- claims of the creating request. The worker has no access; the account purge removes the rows through the profile
-- cascade.
grant select, insert (user_id, auth_session_id, code_hash), delete on app.device_links to enduva_api;

-- Consume ------------------------------------------------------------------------------------------------------------
--
-- Owned by enduva_definer (SECURITY DEFINER), like app.public_activity_share(): it must find a code across users
-- without widening any policy for enduva_api. One statement:
--   * marks the code consumed only if it is unconsumed and unexpired, so a code works once even under concurrent
--     exchanges (the row lock serialises them; the loser sees `consumed_at` set and gets nothing);
--   * returns the link and the user only if the account has a profile, no deletion and no suspension, and the iPhone
--     session that created the code was neither ended nor its device revoked by our API (ADR-0010 → Watch link consume
--     and registration). Such a code is still used up.
-- The API then reads the user's email and ban state at Auth before it mints the Watch's session.
-- It deletes nothing: the API removes a user's old codes when it creates a new one, and on sign-out.
-- Returns NULL for an unknown, used, expired or inactive code, without saying which.

grant select, update (consumed_at) on app.device_links to enduva_definer;
grant select on app.account_suspensions, app.ended_sessions, app.devices to enduva_definer;

set role enduva_definer;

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
      returning l.id, l.user_id, l.auth_session_id
    )
    select pg_catalog.jsonb_build_object('linkId', c.id, 'userId', c.user_id)
    from consumed c
    join app.profiles p on p.user_id operator(pg_catalog.=) c.user_id
    where not exists (select from app.account_deletions d where d.user_id operator(pg_catalog.=) c.user_id)
      and not exists (select from app.account_suspensions s where s.user_id operator(pg_catalog.=) c.user_id)
      and not exists (select from app.ended_sessions e where e.session_id operator(pg_catalog.=) c.auth_session_id)
      and not exists (
        select from app.devices v
        where v.auth_session_id operator(pg_catalog.=) c.auth_session_id and v.revoked_at is not null
      )
  $$;

revoke all on function app.consume_device_link(pg_catalog.text) from public;
grant execute on function app.consume_device_link(pg_catalog.text) to enduva_api;

set role enduva_owner;
