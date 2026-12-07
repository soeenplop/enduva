import { sql } from 'drizzle-orm';
import { check, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { profiles } from './account.js';
import { app } from './app.js';

// Hevy sync (#293): a user's connection to their Hevy account through their personal Hevy API key. Row-level security,
// grants, the job queue and the functions are hand-written SQL in supabase/migrations.

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const inList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

/** Why the last sync failed; cleared by the next successful one. */
export const hevySyncErrors = ['invalid_key', 'unavailable', 'internal_error'] as const;

/**
 * One per user. The API key is AES-256-GCM encrypted by the API (`HEVY_KEY_ENCRYPTION_KEY`); the database never sees
 * it in clear. The webhook URL names `webhook_id`; Hevy sends the token the user configured there in its
 * `Authorization` header, which is checked against `webhook_token_hash` (SHA-256, hex).
 */
export const hevyConnections = app.table(
  'hevy_connections',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    apiKeyCiphertext: text('api_key_ciphertext').notNull(),
    webhookId: uuid('webhook_id').notNull().defaultRandom(),
    webhookTokenHash: text('webhook_token_hash').notNull(),
    /** When the initial import finished; null until then. */
    importedAt: timestamptz('imported_at'),
    /** When the last sync finished. */
    syncedAt: timestamptz('synced_at'),
    /** The `since` of the next incremental sync (Hevy's workout events). */
    eventsSince: timestamptz('events_since'),
    syncError: text('sync_error', { enum: hevySyncErrors }),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('hevy_connections_webhook_id_key').on(t.webhookId),
    check('hevy_connections_webhook_token_hash_check', sql`${t.webhookTokenHash} ~ '^[0-9a-f]{64}$'`),
    check('hevy_connections_sync_error_check', sql`${t.syncError} in (${inList(hevySyncErrors)})`),
    check('hevy_connections_api_key_ciphertext_check', sql`length(${t.apiKeyCiphertext}) between 1 and 1000`),
  ],
);
