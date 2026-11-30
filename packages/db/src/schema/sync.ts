import { sql } from 'drizzle-orm';
import { bigint, check, index, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';

import { profiles } from './account.js';
import { app } from './app.js';

// Sync protocol (ADR-0004, task 1.0a). Functions, triggers, row-level security and grants are hand-written SQL in
// supabase/migrations; drizzle-kit only generates the DDL below. Synced entity tables carry `version`,
// `change_seq` and `deleted_at` and the `app.sync_stamp()` trigger (packages/db/README.md → Synced tables).

/**
 * Mutation operations: `upsert` creates (no base version) or updates (with one); `delete` leaves a tombstone;
 * `restore` brings a tombstone back, only with its exact version.
 */
export const syncOps = ['upsert', 'delete', 'restore'] as const;

/** Outcome of a pushed mutation (ADR-0004 → Push). */
export const syncStatuses = ['applied', 'conflict', 'gone', 'rejected'] as const;

/** Why a mutation was `rejected`: server-defined codes only, so the delivery log never holds client text. */
export const syncRejectReasons = [
  'unknown_entity',
  'invalid_payload',
  'id_conflict',
  'constraint_violation',
  'consent_required',
] as const;

const inList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

const bigintNumber = (name: string) => bigint(name, { mode: 'number' });

/**
 * One row per user: the change feed's sequence. Every write transaction takes `last_seq + 1` and holds the row lock
 * until commit, so the user's sequence numbers become visible in order. `seq_xact` is the transaction that took
 * `last_seq`, so its later writes reuse the number. Only `app.sync_begin()` writes either. `purged_seq` is the highest
 * `change_seq` of a purged tombstone: a pull cursor that may have missed one expires (410).
 */
export const syncState = app.table(
  'sync_state',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    lastSeq: bigintNumber('last_seq').notNull().default(0),
    /** `pg_current_xact_id()` of the transaction that took `last_seq`. */
    seqXact: bigintNumber('seq_xact'),
    purgedSeq: bigintNumber('purged_seq').notNull().default(0),
  },
  (t) => [check('sync_state_seq_check', sql`${t.purgedSeq} >= 0 and ${t.purgedSeq} <= ${t.lastSeq}`)],
);

/**
 * The registered synced entity keys. Migrations of entity tasks insert theirs; the delivery log references them, so it
 * can't hold a client-chosen name.
 */
export const syncEntities = app.table('sync_entities', { name: text('name').primaryKey() }, (t) => [
  check('sync_entities_name_check', sql`${t.name} ~ '^[a-z][a-z0-9_]{0,62}$'`),
]);

/**
 * Delivery log: one row per applied mutation id, so a duplicate delivery returns the stored result instead of being
 * applied twice. Content-free by construction: ids, a registered entity key (null for an unknown one), op, status,
 * versions and a server reason code. Purged after the retention window.
 */
export const syncMutations = app.table(
  'sync_mutations',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    mutationId: uuid('mutation_id').notNull(),
    entity: text('entity').references(() => syncEntities.name),
    entityId: uuid('entity_id').notNull(),
    op: text('op', { enum: syncOps }).notNull(),
    baseVersion: bigintNumber('base_version'),
    status: text('status', { enum: syncStatuses }).notNull(),
    /** Server version after the mutation (`applied`) or the current one (`conflict`); null for `gone`/`rejected`. */
    resultVersion: bigintNumber('result_version'),
    /** Why a mutation was `rejected`, one of `syncRejectReasons`. */
    reason: text('reason', { enum: syncRejectReasons }),
    appliedAt: timestamp('applied_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.mutationId] }),
    index('sync_mutations_applied_at_idx').on(t.appliedAt),
    check('sync_mutations_op_check', sql`${t.op} in (${inList(syncOps)})`),
    check('sync_mutations_status_check', sql`${t.status} in (${inList(syncStatuses)})`),
    check('sync_mutations_reason_check', sql`(${t.status} = 'rejected') = (${t.reason} is not null)`),
    check('sync_mutations_reason_code_check', sql`${t.reason} in (${inList(syncRejectReasons)})`),
    // Only an unknown entity has no registered key.
    check(
      'sync_mutations_entity_check',
      sql`(${t.entity} is null) = (${t.reason} is not distinct from 'unknown_entity')`,
    ),
  ],
);
