// Privacy event log (task G1.3, ADR-0007, ADR-0010 → Privacy log): append-only, in the schema `privacy_log` of the one
// database. An event commits in the same transaction as the change it records, so there is never one without the other.
// The replay (./replay.ts) applies the whole log to a restored system.
import { createHash, randomUUID } from 'node:crypto';

import { ConsentPurpose, ConsentSource } from '@enduva/contracts';
import { type Database, type Transaction, withWorkerScanTx } from '@enduva/db';
import { sql } from 'drizzle-orm';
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

/** An event as stored, with its time as exact Postgres text (microseconds, UTC). */
export type LoggedEvent = PrivacyEvent & { readonly recordedAtText: string };

/**
 * The idempotency key of a user's account deletion: there is only one per Auth user, so a retried or resumed request
 * stores one event. A name-based UUID (version 8, SHA-256 of a fixed prefix and the user ID).
 */
export function accountDeletionEventId(userId: string): string {
  const hex = createHash('sha256').update(`enduva:privacy-log:account_deletion:${userId}`).digest('hex').slice(0, 32);
  const variant = ((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Writes the event in `tx`, the transaction that makes the change it records, as the API or the worker role. `id` makes
 * it idempotent: an event with the same ID is stored once.
 */
export async function recordPrivacyEvent(
  tx: Transaction,
  event: PrivacyEvent,
  id: string = randomUUID(),
): Promise<void> {
  const { type, userId, ...payload } = PrivacyEvent.parse(event);
  await tx.execute(
    sql`insert into privacy_log.events (id, type, user_id, payload)
        values (${id}, ${type}, ${userId}, ${JSON.stringify(payload)}::jsonb) on conflict (id) do nothing`,
  );
}

const PAGE = 1000;

/** Every event in log order, in pages, read as the worker. */
export async function* privacyEvents(db: Database): AsyncGenerator<LoggedEvent> {
  for (let after = '0'; ;) {
    const { rows } = await withWorkerScanTx(db, (tx) =>
      tx.execute<{
        seq: string;
        type: string;
        user_id: string;
        payload: Record<string, unknown>;
        recorded_at: string;
      }>(
        sql`select seq::text, type, user_id, payload,
                   to_char(recorded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as recorded_at
            from privacy_log.events where seq > ${after}::bigint order by events.seq limit ${PAGE}`,
      ),
    );
    for (const row of rows) {
      const event = PrivacyEvent.parse({ ...row.payload, type: row.type, userId: row.user_id });
      yield { ...event, recordedAtText: row.recorded_at };
    }
    if (rows.length < PAGE) return;
    after = rows.at(-1)!.seq;
  }
}
