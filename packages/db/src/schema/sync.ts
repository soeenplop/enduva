import { sql } from 'drizzle-orm';
import { bigint, check, index, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';

import { profiles } from './account.js';
import { app } from './app.js';

// Sync protocol (ADR-0004, task 1.0a). Functions, triggers, row-level security and grants are hand-written SQL in
// supabase/migrations; drizzle-kit only generates the DDL below. Synced entity tables carry `version`,
// `change_seq` and `deleted_at` and the `app.sync_stamp()` trigger (packages/db/README.md → Synced tables).

/** Mutation operations: `upsert` creates (no base version) or updates (with one); `delete` leaves a tombstone. */
export const syncOps = ['upsert', 'delete'] as const;

/** Outcome of a pushed mutation (ADR-0004 → Push). */
export const syncStatuses = ['applied', 'conflict', 'gone', 'rejected'] as const;

const bigintNumber = (name: string) => bigint(name, { mode: 'number' });

/**
 * One row per user: the change feed's sequence. Every write transaction takes `last_seq + 1` and holds the row lock
 * until commit, so the user's sequence numbers become visible in order. `purged_seq` is the highest `change_seq` of
 * a purged tombstone: a pull cursor below it may have missed a delete and expires (410).
 */
export const syncState = app.table(
  'sync_state',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    lastSeq: bigintNumber('last_seq').notNull().default(0),
    purgedSeq: bigintNumber('purged_seq').notNull().default(0),
  },
  (t) => [check('sync_state_seq_check', sql`${t.purgedSeq} >= 0 and ${t.purgedSeq} <= ${t.lastSeq}`)],
);

/**
 * Delivery log: one row per applied mutation id, so a duplicate delivery returns the stored result instead of being
 * applied twice. Holds ids, op, status and versions only, never entity content. Purged after the retention window.
 */
export const syncMutations = app.table(
  'sync_mutations',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    mutationId: uuid('mutation_id').notNull(),
    entity: text('entity').notNull(),
    entityId: uuid('entity_id').notNull(),
    op: text('op', { enum: syncOps }).notNull(),
    baseVersion: bigintNumber('base_version'),
    status: text('status', { enum: syncStatuses }).notNull(),
    /** Server version after the mutation (`applied`) or the current one (`conflict`); null for `gone`/`rejected`. */
    resultVersion: bigintNumber('result_version'),
    /** Why a mutation was `rejected`, e.g. `invalid_payload`. */
    reason: text('reason'),
    appliedAt: timestamp('applied_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.mutationId] }),
    index('sync_mutations_applied_at_idx').on(t.appliedAt),
    check('sync_mutations_op_check', sql`${t.op} in ('upsert', 'delete')`),
    check('sync_mutations_status_check', sql`${t.status} in ('applied', 'conflict', 'gone', 'rejected')`),
    check('sync_mutations_reason_check', sql`(${t.status} = 'rejected') = (${t.reason} is not null)`),
  ],
);
