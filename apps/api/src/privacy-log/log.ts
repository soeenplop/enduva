// Privacy event log (task G1.3, ADR-0003): append-only, in its own Postgres database outside the main Supabase
// database, so a restore of that database or of Storage can't roll it back. Every event is written, and durable,
// before the irreversible action or state change it records; replay (./replay.ts) applies the whole log to a restored
// system.
import { randomUUID } from 'node:crypto';

import { ConsentPurpose, ConsentSource } from '@enduva/contracts';
import pg from 'pg';
import { z } from 'zod';

const Uuid = z.uuid();

/** One event. The user ID is the Supabase Auth user ID. */
export const PrivacyEvent = z.discriminatedUnion('type', [
  /** The user asked for their account to be deleted (`DELETE /v1/me`). */
  z.object({ type: z.literal('account_deletion'), userId: Uuid }),
  /** A consent for one purpose was granted (with its text version) or withdrawn. */
  z.object({
    type: z.literal('consent_change'),
    userId: Uuid,
    purpose: ConsentPurpose,
    granted: z.boolean(),
    consentVersion: z.string().min(1).nullable(),
    source: ConsentSource,
  }),
  /** The user's health data recorded up to `before` (ISO timestamp) is purged (issue #212). */
  z.object({ type: z.literal('health_data_purge'), userId: Uuid, before: z.iso.datetime({ offset: true }) }),
]);
export type PrivacyEvent = z.output<typeof PrivacyEvent>;

/** An event as stored: its log position and idempotency key. */
export type LoggedEvent = PrivacyEvent & { readonly seq: bigint; readonly id: string; readonly recordedAt: Date };

export interface PrivacyLog {
  /**
   * Writes the event and resolves once it is durable (committed). `id` makes it idempotent: an event with the same
   * ID is stored once. Rejects if the log can't be reached; the caller then must not do the action.
   */
  append(event: PrivacyEvent, id?: string): Promise<void>;
  /** Every event in log order, in pages. */
  events(): AsyncIterable<LoggedEvent>;
  close(): Promise<void>;
}

/** The log's schema, applied idempotently before first use (see the trigger: append-only). */
export const SCHEMA = `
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
`;

/** Serialises concurrent schema setup (two processes starting at once). */
const SCHEMA_LOCK = 7_301_013;
const PAGE = 1000;
const TIMEOUT_MS = 5_000;

/** The log in the Postgres database at `connectionString` (the `privacy-log` service, ADR-0003). */
export function postgresPrivacyLog(connectionString: string, max = 2): PrivacyLog {
  const pool = new pg.Pool({
    connectionString,
    max,
    connectionTimeoutMillis: TIMEOUT_MS,
    statement_timeout: TIMEOUT_MS,
    application_name: 'enduva-privacy-log',
  });
  // An idle client that fails is dropped by the pool; the next call reconnects.
  pool.on('error', () => undefined);

  let ready: Promise<void> | undefined;
  const ensureSchema = (): Promise<void> =>
    (ready ??= (async () => {
      const client = await pool.connect();
      try {
        await client.query('begin');
        await client.query('select pg_advisory_xact_lock($1)', [SCHEMA_LOCK]);
        await client.query(SCHEMA);
        await client.query('commit');
        client.release();
      } catch (error) {
        client.release(true);
        throw error;
      }
    })().catch((error: unknown) => {
      ready = undefined;
      throw error;
    }));

  return {
    async append(event, id = randomUUID()) {
      const { type, userId, ...payload } = PrivacyEvent.parse(event);
      await ensureSchema();
      // Autocommit: the query resolves after the commit is flushed.
      await pool.query(
        `insert into privacy_events (id, type, user_id, payload) values ($1, $2, $3, $4) on conflict (id) do nothing`,
        [id, type, userId, JSON.stringify(payload)],
      );
    },
    async *events() {
      await ensureSchema();
      for (let after = '0'; ;) {
        const { rows } = await pool.query<{
          seq: string;
          id: string;
          type: string;
          user_id: string;
          payload: Record<string, unknown>;
          recorded_at: Date;
        }>(
          `select seq::text, id, type, user_id, payload, recorded_at from privacy_events
           where seq > $1 order by privacy_events.seq limit ${PAGE}`,
          [after],
        );
        for (const row of rows) {
          const event = PrivacyEvent.parse({ ...row.payload, type: row.type, userId: row.user_id });
          yield { ...event, seq: BigInt(row.seq), id: row.id, recordedAt: row.recorded_at };
        }
        if (rows.length < PAGE) return;
        after = rows.at(-1)!.seq;
      }
    },
    close: () => pool.end(),
  };
}
