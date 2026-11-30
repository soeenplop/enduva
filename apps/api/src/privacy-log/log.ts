// Privacy event log (task G1.3, ADR-0007): append-only, in its own Postgres database outside the main Supabase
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

  return {
    async append(event, id = randomUUID()) {
      const { type, userId, ...payload } = PrivacyEvent.parse(event);
      // Autocommit: the query resolves after the commit is flushed.
      await pool
        .query(
          `insert into privacy_events (id, type, user_id, payload) values ($1, $2, $3, $4) on conflict (id) do nothing`,
          [id, type, userId, JSON.stringify(payload)],
        )
        .catch(unprovisioned);
    },
    async *events() {
      for (let after = '0'; ;) {
        const { rows } = await pool
          .query<{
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
          )
          .catch(unprovisioned);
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
