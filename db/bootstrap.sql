-- Roles, memberships, schemas and extensions of the one Enduva database (ADR-0010 → Roles and grants on plain Postgres).
--
-- The bootstrap phase of `db-migrate` (packages/db/src/migrate.ts) runs this as the container's superuser `postgres`, in
-- the application database, in one transaction and before any migration. Idempotent and declarative: every run creates
-- what is missing and re-asserts role attributes, memberships and login passwords, so rotating a password is a redeploy.
-- A role change goes here, never into a migration; packages/db/test/integration/catalog.test.ts pins the result.
--
-- Passwords come as SCRAM-SHA-256 verifiers in the session settings `enduva.verifier.<role>`, which the runner computes
-- from its environment (scramVerifier), so no plaintext password reaches the server. This file never contains one.
--
--   enduva_migrator      login of the migrate phase. No superuser, no CREATEROLE, no BYPASSRLS, and no privilege of its
--                        own beyond the migration ledger: each migration statement runs under the owner role it creates
--                        objects for (`set role`; the runner starts every file as enduva_owner).
--   enduva_owner         owns everything in `app` and `pgboss`.
--   catalog_owner        owns everything in `catalog`.
--   privacy_log_owner    owns `privacy_log`.
--   enduva_definer       BYPASSRLS. Owns the SECURITY DEFINER functions that act across users, and nothing else. Holds
--                        only the table privileges those functions need (granted next to each in the migrations).
--   enduva_api           privileges of the API's request path. No login, no BYPASSRLS, owns nothing.
--   enduva_worker        privileges of background jobs, likewise.
--   enduva_api_login     login of the API. NOINHERIT: no privileges of its own, it must `set local role enduva_api` inside
--                        each transaction (withUserTx).
--   enduva_worker_login  login of the worker, the same with `enduva_worker`.
--   food_catalog_app     login of the catalog import jobs. Privileges in `catalog` only.
--   enduva_backup        login of the backup job only. Reads everything (BYPASSRLS, pg_read_all_data), writes nothing.

-- A failing statement must not put a verifier into the server log. The runner turned logging off before it sent them
-- (QUIET_LOGGING in packages/db/src/migrate.ts); repeated here for a run by hand.
set local log_statement = 'none';
set local log_min_error_statement = 'panic';

do $$
declare
  wanted record;
  secret text;
begin
  for wanted in
    select * from (values
      ('enduva_owner', false, false),
      ('catalog_owner', false, false),
      ('privacy_log_owner', false, false),
      ('enduva_definer', false, true),
      ('enduva_api', false, false),
      ('enduva_worker', false, false),
      ('enduva_migrator', true, false),
      ('enduva_api_login', true, false),
      ('enduva_worker_login', true, false),
      ('food_catalog_app', true, false),
      ('enduva_backup', true, true)
    ) as r (name, can_login, bypass_rls)
  loop
    if not exists (select from pg_roles where rolname = wanted.name) then
      execute format('create role %I', wanted.name);
    end if;
    execute format(
      'alter role %I nosuperuser nocreatedb nocreaterole noreplication noinherit %s %s',
      wanted.name,
      case when wanted.can_login then 'login' else 'nologin' end,
      case when wanted.bypass_rls then 'bypassrls' else 'nobypassrls' end
    );
    if wanted.can_login then
      secret := nullif(current_setting('enduva.verifier.' || wanted.name, true), '');
      if secret is null then
        raise exception 'No password given for %', wanted.name;
      end if;
      -- Only a verifier: a plaintext password here would be in the statement PostgreSQL may log.
      if secret !~ '^SCRAM-SHA-256\$[0-9]+:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$' then
        raise exception 'The password of % is not a SCRAM-SHA-256 verifier', wanted.name;
      end if;
      execute format('alter role %I password %L', wanted.name, secret);
    end if;
  end loop;
end
$$;

-- The migrator may switch to the owner roles, the runtime logins only to their own role. Nobody inherits anything.
grant enduva_owner, catalog_owner, privacy_log_owner, enduva_definer to enduva_migrator
  with inherit false, set true, admin false;
grant enduva_api to enduva_api_login with inherit false, set true, admin false;
grant enduva_worker to enduva_worker_login with inherit false, set true, admin false;
-- pg_dump reads every table through this; BYPASSRLS gets it past forced row-level security.
grant pg_read_all_data to enduva_backup with inherit true, set false, admin false;

-- Nobody but the logins connects, and nobody creates temporary objects: they would sit on a function's search path.
do $$
begin
  execute format('revoke all on database %I from public', current_database());
  execute format(
    'grant connect on database %I to enduva_migrator, enduva_api_login, enduva_worker_login, food_catalog_app, enduva_backup',
    current_database()
  );
  -- JIT compilation costs more than it saves on short requests: with it, an RLS-filtered search took three times as
  -- long. Every new session of this database starts without it.
  execute format('alter database %I set jit = off', current_database());
end
$$;
revoke create on schema public from public;

create schema if not exists app authorization enduva_owner;
create schema if not exists pgboss authorization enduva_owner;
create schema if not exists catalog authorization catalog_owner;
create schema if not exists privacy_log authorization privacy_log_owner;
create schema if not exists extensions;
create schema if not exists enduva_migrations authorization enduva_migrator;

-- Function bodies and indexes name the extensions' objects schema-qualified (extensions.unaccent, …).
create extension if not exists pg_trgm with schema extensions;
create extension if not exists unaccent with schema extensions;

-- USAGE per schema; table, column and function privileges are granted in the migrations, next to each object.
grant usage on schema app to enduva_api, enduva_worker;
grant usage on schema catalog to enduva_api, enduva_worker, food_catalog_app;
grant usage on schema privacy_log to enduva_api, enduva_worker;
grant usage on schema extensions to catalog_owner, enduva_api, enduva_worker;
-- enduva_definer creates and replaces its own functions there.
grant usage, create on schema app to enduva_definer;

-- PostgreSQL grants EXECUTE on every new function to PUBLIC by default, and a schema-scoped ALTER DEFAULT PRIVILEGES
-- can't take away a global default, so the default is changed per owner. Each function still revokes PUBLIC explicitly.
alter default privileges for role enduva_owner revoke execute on functions from public;
alter default privileges for role catalog_owner revoke execute on functions from public;
alter default privileges for role privacy_log_owner revoke execute on functions from public;
alter default privileges for role enduva_definer revoke execute on functions from public;

-- The ledger: which migration files this database has, with the SHA-256 of each as applied.
create table if not exists enduva_migrations.applied (
  version text primary key,
  name text not null,
  sha256 text not null,
  applied_at timestamptz not null default now()
);
alter table enduva_migrations.applied owner to enduva_migrator;
-- The API reports the ledger (`GET /v1/health/migrations`): what the deploy pipeline verifies a candidate against.
grant usage on schema enduva_migrations to enduva_api;
grant select (version, name, sha256) on enduva_migrations.applied to enduva_api;

-- A migration file can't end the runner's transaction (packages/db/src/migrate.ts, runFile): the runner writes the
-- file's ledger row before the file and marks it complete in `enduva.migration_complete` after it. A commit in
-- between, such as a COMMIT in the file, runs this deferred check first and fails, so the file is rolled back
-- instead of committed without its row.
create or replace function enduva_migrations.require_complete() returns trigger
  language plpgsql
  set search_path = pg_catalog, pg_temp
as $$
begin
  if current_setting('enduva.migration_complete', true) is distinct from new.version then
    raise exception 'migration % ended the runner''s transaction', new.version;
  end if;
  return null;
end
$$;
alter function enduva_migrations.require_complete() owner to enduva_migrator;
revoke execute on function enduva_migrations.require_complete() from public;
do $$
begin
  if not exists (
    select from pg_trigger
    where tgname = 'require_complete' and tgrelid = 'enduva_migrations.applied'::regclass
  ) then
    create constraint trigger require_complete after insert on enduva_migrations.applied
      deferrable initially deferred for each row execute function enduva_migrations.require_complete();
  end if;
end
$$;
