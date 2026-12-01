// Provisioning of the privacy event log (ADR-0007), run with the log database's OWNER credentials, never by the API
// or the worker: the one-shot `privacy-log-migrate` service (`node dist/privacy-log-provision.js`) before they start,
// and the tests' stand-in. Idempotent. The runtime role it creates gets SELECT on the table and INSERT on the
// writer's columns only (`id`, `type`, `user_id`, `payload`): `seq` and `recorded_at`, which replay trusts for order
// and time, are always the server's. It can't change or remove history, drop or disable the trigger, or alter the
// table.
import pg from 'pg';

/** The log's table and its append-only trigger. Owned by the provisioning (owner) role. */
const SCHEMA = `
create table if not exists privacy_events (
  seq bigint generated always as identity primary key,
  id uuid not null unique,
  type text not null check (type in ('account_deletion', 'consent_change', 'health_data_purge')),
  user_id uuid not null,
  payload jsonb not null default '{}'::jsonb,
  recorded_at timestamptz not null default now()
);
create index if not exists privacy_events_user_idx on privacy_events (user_id, seq);
create or replace function privacy_events_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'privacy_events is append-only' using errcode = 'insufficient_privilege';
end
$$;
create or replace trigger privacy_events_no_update before update or delete on privacy_events
  for each row execute function privacy_events_append_only();
create or replace trigger privacy_events_no_truncate before truncate on privacy_events
  for each statement execute function privacy_events_append_only();
create index if not exists privacy_events_type_idx on privacy_events (type, user_id);
-- The log's identity, created once with the log. The main database remembers it (app.privacy_log_binding), so a log
-- recreated empty after a lost volume is noticed instead of passing as a log without events (./binding.ts).
create table if not exists privacy_log_instance (
  singleton boolean primary key default true check (singleton),
  id uuid not null,
  created_at timestamptz not null default now()
);
revoke all on privacy_log_instance from public;
revoke all on privacy_events from public;
revoke all on function privacy_events_append_only() from public;
`;

/** Serialises concurrent provisioning runs. */
const PROVISION_LOCK = 7_301_013;

export interface ProvisionOptions {
  /** The log database as its owner (the container's `POSTGRES_USER`). Created if it doesn't exist. */
  readonly ownerUrl: string;
  /** The runtime login the API, the worker and the replay use. */
  readonly appRole: string;
  readonly appPassword: string;
  /**
   * The identity a newly created log gets; random by default. Only for local stand-ins that several test suites and
   * local stacks share with one main database. An existing log keeps its identity.
   */
  readonly instanceId?: string;
}

export interface Provisioned {
  /** The log's identity (privacy_log_instance). */
  readonly instanceId: string;
  /** This run created the log (an empty database: first deploy, or a lost volume). */
  readonly created: boolean;
}

const ROLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

/** Creates the database (if missing), the table, the trigger and the runtime role with its grants. */
export async function provisionPrivacyLog({
  ownerUrl,
  appRole,
  appPassword,
  instanceId,
}: ProvisionOptions): Promise<Provisioned> {
  if (!ROLE_NAME.test(appRole)) throw new TypeError('The runtime role must be a plain lower-case identifier');
  if (appPassword.length < 16) throw new TypeError('The runtime role password must be at least 16 characters');
  const url = new URL(ownerUrl);
  const database = decodeURIComponent(url.pathname.slice(1));
  await createDatabase(url, database);

  const client = new pg.Client({ connectionString: ownerUrl, application_name: 'enduva-privacy-log-provision' });
  await client.connect();
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock($1)', [PROVISION_LOCK]);
    await client.query(SCHEMA);
    const created = await client.query(
      `insert into privacy_log_instance (id) values (coalesce($1::uuid, gen_random_uuid())) on conflict do nothing`,
      [instanceId ?? null],
    );
    const { rows: identity } = await client.query<{ id: string }>('select id from privacy_log_instance');
    const { rowCount } = await client.query('select from pg_roles where rolname = $1', [appRole]);
    const verb = rowCount === 0 ? 'create' : 'alter';
    // DDL takes no parameters: format() quotes the name and the password.
    const { rows } = await client.query<{ statement: string }>(
      `select format('${verb} role %I with login noinherit nocreatedb nocreaterole password %L', $1::text, $2::text)
         as statement`,
      [appRole, appPassword],
    );
    await client.query(rows[0]!.statement);
    const grants = await client.query<{ statement: string }>(
      `select format('grant connect on database %I to %I', $1::text, $2::text) as statement
       union all select format('revoke all on privacy_events from %I', $2::text)
       union all select format('grant select, insert (id, type, user_id, payload) on privacy_events to %I', $2::text)
       union all select format('revoke all on privacy_log_instance from %I', $2::text)
       union all select format('grant select on privacy_log_instance to %I', $2::text)`,
      [database, appRole],
    );
    for (const { statement } of grants.rows) await client.query(statement);
    await client.query('commit');
    return { instanceId: identity[0]!.id, created: created.rowCount === 1 };
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

/** Creates the database through the server's `postgres` maintenance database if it doesn't exist yet. */
async function createDatabase(ownerUrl: URL, database: string): Promise<void> {
  const maintenance = new URL(ownerUrl);
  maintenance.pathname = '/postgres';
  const client = new pg.Client({ connectionString: maintenance.toString() });
  await client.connect();
  try {
    const { rowCount } = await client.query('select from pg_database where datname = $1', [database]);
    if (rowCount !== 0) return;
    const { rows } = await client.query<{ statement: string }>(
      `select format('create database %I', $1::text) as statement`,
      [database],
    );
    await client.query(rows[0]!.statement).catch((error: unknown) => {
      // Another run created it meanwhile.
      if ((error as { code?: unknown }).code !== '42P04') throw error;
    });
  } finally {
    await client.end();
  }
}
