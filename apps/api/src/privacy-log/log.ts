// Privacy event log (task G1.3, ADR-0007): append-only, in its own Postgres database outside the main Supabase
// database, so a restore of that database or of Storage can't roll it back. Every event is written, and durable,
// before the irreversible action or state change it records; replay (./replay.ts) applies the whole log to a restored
// system.
import { createHash, randomUUID } from 'node:crypto';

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

/** An event as stored: its log position, idempotency key and timestamp (both Date and exact Postgres text). */
export type LoggedEvent = PrivacyEvent & {
  readonly seq: bigint;
  readonly id: string;
  readonly recordedAt: Date;
  readonly recordedAtText: string;
};

export interface PrivacyLog {
  /**
   * Writes the event and resolves once it is durable (committed). `id` makes it idempotent: an event with the same
   * ID is stored once. Rejects if the log can't be reached; the caller then must not do the action. With
   * `expectedInstance`, rejects with `PrivacyLogMismatchError` unless the connection that writes is to that log.
   */
  append(event: PrivacyEvent, id?: string, expectedInstance?: string): Promise<void>;
  /** Every event in log order (after `after`, a `seq`, if given), in pages, all read on one connection. */
  events(options?: { readonly after?: bigint; readonly expectedInstance?: string }): AsyncIterable<LoggedEvent>;
  /** Every user with an `account_deletion` event, from a full scan: a late-committing event is never skipped. */
  deletedUserIds(expectedInstance?: string): Promise<string[]>;
  /** The log's identity, created once when the log was first provisioned (see ./binding.ts), read afresh. */
  instanceId(): Promise<string>;
  close(): Promise<void>;
}

/** The log is not the one the main database's history was written to (lost or replaced volume). */
export class PrivacyLogMismatchError extends Error {
  override readonly name = 'PrivacyLogMismatchError';

  constructor() {
    super('The privacy event log is not the one this database is bound to: restore it from its backup (ADR-0007)');
  }
}

/**
 * The idempotency key of a user's account deletion: there is only one per Auth user, so a retried or resumed request
 * stores one event. A name-based UUID (version 8, SHA-256 of a fixed prefix and the user ID).
 */
export function accountDeletionEventId(userId: string): string {
  const hex = createHash('sha256').update(`enduva:privacy-log:account_deletion:${userId}`).digest('hex').slice(0, 32);
  const variant = ((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const PAGE = 1000;
const TIMEOUT_MS = 5_000;

/** The log's table doesn't exist: the database was never provisioned (./provision.ts) or is the wrong one. */
export class PrivacyLogUnprovisionedError extends Error {
  override readonly name = 'PrivacyLogUnprovisionedError';

  constructor() {
    super('The privacy event log is not provisioned in this database');
  }
}

/** `undefined_table`: the runtime role never creates the log, so a missing table means a missing log. */
function unprovisioned(error: unknown): never {
  if ((error as { code?: unknown }).code === '42P01') throw new PrivacyLogUnprovisionedError();
  throw error;
}

/**
 * The log in the Postgres database at `connectionString` (the `privacy-log` service, ADR-0007), as the runtime role:
 * INSERT and SELECT on the provisioned table, nothing else. It never creates the log; reading or writing an
 * unprovisioned database rejects with `PrivacyLogUnprovisionedError` instead of returning an empty history.
 */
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

  // The identity of each connection's log, read once per connection: a connection never changes its database, but a
  // reconnect may reach a log that replaced the old one at the same address, so it is read again on every new one.
  const identities = new WeakMap<pg.PoolClient, string>();
  const identityOf = async (client: pg.PoolClient): Promise<string> => {
    let identity = identities.get(client);
    if (identity === undefined) {
      const { rows } = await client.query<{ id: string }>('select id from privacy_log_instance').catch(unprovisioned);
      if (rows[0] === undefined) throw new PrivacyLogUnprovisionedError();
      identity = rows[0].id;
      identities.set(client, identity);
    }
    return identity;
  };
  /** Runs `fn` on one connection, after checking that it reaches the expected log (if one is given). */
  const onLog = async <T>(expectedInstance: string | undefined, fn: (client: pg.PoolClient) => Promise<T>) => {
    const client = await pool.connect();
    let broken = false;
    try {
      const identity = await identityOf(client);
      if (expectedInstance !== undefined && identity !== expectedInstance) throw new PrivacyLogMismatchError();
      return await fn(client);
    } catch (error) {
      broken = !(error instanceof PrivacyLogMismatchError || error instanceof PrivacyLogUnprovisionedError);
      throw error;
    } finally {
      client.release(broken);
    }
  };

  return {
    async append(event, id = randomUUID(), expectedInstance) {
      const { type, userId, ...payload } = PrivacyEvent.parse(event);
      // Autocommit: the query resolves after the commit is flushed.
      await onLog(expectedInstance, (client) =>
        client
          .query(
            `insert into privacy_events (id, type, user_id, payload) values ($1, $2, $3, $4) on conflict (id) do nothing`,
            [id, type, userId, JSON.stringify(payload)],
          )
          .catch(unprovisioned),
      );
    },
    async *events({ after: start = 0n, expectedInstance } = {}) {
      const client = await pool.connect();
      let broken = true;
      try {
        const identity = await identityOf(client);
        if (expectedInstance !== undefined && identity !== expectedInstance) throw new PrivacyLogMismatchError();
        for (let after = start.toString(); ;) {
          const { rows } = await client
            .query<{
              seq: string;
              id: string;
              type: string;
              user_id: string;
              payload: Record<string, unknown>;
              recorded_at: Date;
              recorded_at_text: string;
            }>(
              `select seq::text, id, type, user_id, payload, recorded_at,
                      to_char(recorded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as recorded_at_text
               from privacy_events
               where seq > $1 order by privacy_events.seq limit ${PAGE}`,
              [after],
            )
            .catch(unprovisioned);
          for (const row of rows) {
            const event = PrivacyEvent.parse({ ...row.payload, type: row.type, userId: row.user_id });
            yield {
              ...event,
              seq: BigInt(row.seq),
              id: row.id,
              recordedAt: row.recorded_at,
              recordedAtText: row.recorded_at_text,
            };
          }
          if (rows.length < PAGE) break;
          after = rows.at(-1)!.seq;
        }
        broken = false;
      } finally {
        client.release(broken);
      }
    },
    deletedUserIds: (expectedInstance) =>
      onLog(expectedInstance, async (client) => {
        const { rows } = await client
          .query<{ user_id: string }>(`select distinct user_id from privacy_events where type = 'account_deletion'`)
          .catch(unprovisioned);
        return rows.map((row) => row.user_id);
      }),
    instanceId: () => onLog(undefined, identityOf),
    close: () => pool.end(),
  };
}
