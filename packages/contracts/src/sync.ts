import * as z from 'zod';

// Sync protocol (ADR-0004): push, pull and snapshot. Entity payloads are generic objects here; each synced entity
// validates its own payload on the server.

/** Most mutations one push may carry. */
export const SYNC_PUSH_MAX = 100;
export const SYNC_PULL_DEFAULT_LIMIT = 500;
export const SYNC_PULL_MAX_LIMIT = 1000;

const version = z.int().min(1).max(Number.MAX_SAFE_INTEGER);
const payload = z.record(z.string(), z.unknown());

export const SyncOp = z.enum(['upsert', 'delete']).meta({ id: 'SyncOp' });
export type SyncOp = z.output<typeof SyncOp>;

/** One outbox entry. `upsert` without `baseVersion` creates, with it updates; `delete` always names its base. */
export const SyncMutation = z
  .strictObject({
    mutationId: z.uuid(),
    entity: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,62}$/)
      .meta({ description: 'Wire name of the synced entity' }),
    entityId: z.uuid(),
    op: SyncOp,
    baseVersion: version.optional().meta({ description: 'The server version the change was made against' }),
    /** The whole entity state for `upsert`, as the entity's contract describes it. Absent for `delete`. */
    payload: payload.optional(),
    clientTime: z.iso.datetime({ offset: true }).optional(),
  })
  .refine((m) => (m.op === 'upsert' ? m.payload !== undefined : m.payload === undefined && m.baseVersion !== undefined))
  .meta({
    id: 'SyncMutation',
    description: '`upsert` needs `payload`; `delete` needs `baseVersion` and no `payload`',
  });
export type SyncMutation = z.output<typeof SyncMutation>;

export const SyncPushRequest = z
  .strictObject({ mutations: z.array(SyncMutation).min(1).max(SYNC_PUSH_MAX) })
  .meta({ id: 'SyncPushRequest' });
export type SyncPushRequest = z.output<typeof SyncPushRequest>;

/** A row as the server holds it: live (`data`) or a tombstone (`deleted`, no `data`). */
export const SyncRecord = z
  .object({
    entity: z.string(),
    id: z.uuid(),
    version,
    deleted: z.boolean(),
    data: payload.nullable(),
  })
  .meta({ id: 'SyncRecord' });
export type SyncRecord = z.output<typeof SyncRecord>;

export const syncStatuses = ['applied', 'conflict', 'gone', 'rejected'] as const;
export const SyncStatus = z.enum(syncStatuses).meta({
  id: 'SyncStatus',
  description:
    '`applied`: done, `record` is the new state. `conflict`: stale base version, a deleted row or an existing id; `record` is the server state. `gone`: the row does not exist (never created or purged). `rejected`: see `reason`',
});
export type SyncStatus = z.output<typeof SyncStatus>;

/** Why a mutation was rejected. A plain string on the wire, so a later reason doesn't break older clients. */
export const syncRejectReasons = ['unknown_entity', 'invalid_payload', 'id_conflict', 'constraint_violation'] as const;
export type SyncRejectReason = (typeof syncRejectReasons)[number] | (string & {});

export const SyncMutationResult = z
  .object({
    mutationId: z.uuid(),
    status: SyncStatus,
    /** True if this mutation id had been applied before: the stored result, with the current record. */
    duplicate: z.boolean(),
    version: version.nullable(),
    /** Absent for `gone` and `rejected` (optional, not nullable: the Swift generator drops a nullable `$ref`). */
    record: SyncRecord.optional(),
    reason: z
      .string()
      .nullable()
      .meta({ description: `For \`rejected\`: ${syncRejectReasons.join(', ')}` }),
  })
  .meta({ id: 'SyncMutationResult' });
export type SyncMutationResult = z.output<typeof SyncMutationResult>;

export const SyncPushResponse = z
  .object({ results: z.array(SyncMutationResult).meta({ description: 'One per mutation, in request order' }) })
  .meta({ id: 'SyncPushResponse' });
export type SyncPushResponse = z.output<typeof SyncPushResponse>;

const token = z.string().min(1).max(512);

export const SyncPullQuery = z.strictObject({
  cursor: token.optional().meta({ description: 'Opaque. Absent: from the start of the feed' }),
  limit: z.coerce.number().int().min(1).max(SYNC_PULL_MAX_LIMIT).optional(),
});

export const SyncPullResponse = z
  .object({
    changes: z.array(SyncRecord),
    cursor: z.string().meta({ description: 'Opaque. Pass it to the next pull' }),
    hasMore: z.boolean(),
  })
  .meta({ id: 'SyncPullResponse' });
export type SyncPullResponse = z.output<typeof SyncPullResponse>;

export const SyncSnapshotQuery = z.strictObject({
  page: token.optional().meta({ description: 'Opaque `nextPage` of the previous page. Absent: first page' }),
  limit: z.coerce.number().int().min(1).max(SYNC_PULL_MAX_LIMIT).optional(),
});

export const SyncSnapshotResponse = z
  .object({
    records: z.array(SyncRecord).meta({ description: 'Live rows only' }),
    nextPage: z.string().nullable(),
    cursor: z
      .string()
      .nullable()
      .meta({ description: 'On the last page (`nextPage` null): where to continue pulling' }),
  })
  .meta({ id: 'SyncSnapshotResponse' });
export type SyncSnapshotResponse = z.output<typeof SyncSnapshotResponse>;
