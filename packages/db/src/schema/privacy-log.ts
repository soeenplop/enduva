import { sql } from 'drizzle-orm';
import { bigint, check, index, jsonb, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';

import { privacyLog } from './app.js';

export const privacyEventTypes = ['account_deletion', 'consent_change', 'health_data_purge'] as const;

/**
 * The privacy event log (ADR-0007, ADR-0010 → Privacy log): append-only for every role (a trigger rejects update,
 * delete and truncate). `seq` and `recorded_at` are the database's; the runtime roles insert the other columns only.
 * `user_id` is the Supabase Auth user ID, without a foreign key: the log outlives the account.
 */
export const privacyEvents = privacyLog.table(
  'events',
  {
    seq: bigint('seq', { mode: 'bigint' }).generatedAlwaysAsIdentity().primaryKey(),
    id: uuid('id').notNull(),
    type: text('type', { enum: privacyEventTypes }).notNull(),
    userId: uuid('user_id').notNull(),
    payload: jsonb('payload')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'`),
    recordedAt: timestamp('recorded_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    unique('events_id_key').on(t.id),
    index('events_user_idx').on(t.userId, t.seq),
    index('events_type_idx').on(t.type, t.userId),
    check('events_type_check', sql`${t.type} in (${sql.raw(privacyEventTypes.map((type) => `'${type}'`).join(', '))})`),
  ],
);
