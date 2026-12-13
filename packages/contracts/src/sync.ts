import * as z from 'zod';

// Sync protocol (ADR-0004): push, pull and snapshot. Entity payloads are generic objects here; each synced entity
// validates its own payload on the server.

/** Most mutations one push may carry. */
export const SYNC_PUSH_MAX = 100;
/** Largest push body in bytes (JSON). One activity with the most laps is about 150 KiB; clients batch by size too. */
export const SYNC_PUSH_MAX_BYTES = 1024 * 1024;
export const SYNC_PULL_DEFAULT_LIMIT = 500;
export const SYNC_PULL_MAX_LIMIT = 1000;

const version = z.int().min(1).max(Number.MAX_SAFE_INTEGER);
const payload = z.record(z.string(), z.unknown());

export const SyncOp = z.enum(['upsert', 'delete', 'restore']).meta({ id: 'SyncOp' });
export type SyncOp = z.output<typeof SyncOp>;

const mutationBase = {
  mutationId: z.uuid(),
  entity: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,62}$/)
    .meta({ description: 'Wire name of the synced entity' }),
  entityId: z.uuid(),
  clientTime: z.iso.datetime({ offset: true }).optional(),
};
const baseVersion = version.meta({ description: 'The server version the change was made against' });
/** The whole entity state, as the entity's contract describes it. */
const statePayload = payload.meta({ description: 'The whole entity state, as the entity’s contract describes it' });

/** Creates (no `baseVersion`) or updates (with it). Never restores a deleted row. */
export const SyncUpsert = z
  .strictObject({
    ...mutationBase,
    op: z.literal('upsert'),
    baseVersion: baseVersion.optional(),
    payload: statePayload,
  })
  .meta({ id: 'SyncUpsert' });
/** Leaves a tombstone. */
export const SyncDelete = z
  .strictObject({ ...mutationBase, op: z.literal('delete'), baseVersion })
  .meta({ id: 'SyncDelete' });
/** Brings a tombstone back: an explicit user action, with the tombstone's exact version. */
export const SyncRestore = z
  .strictObject({ ...mutationBase, op: z.literal('restore'), baseVersion, payload: statePayload })
  .meta({ id: 'SyncRestore' });

/** One outbox entry, by `op`. Each variant states which of `baseVersion` and `payload` it needs. */
export const SyncMutation = z
  .discriminatedUnion('op', [SyncUpsert, SyncDelete, SyncRestore])
  .meta({ id: 'SyncMutation' });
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
    '`applied`: done, `record` is the new state. `conflict`: stale base version, a deleted row (or a restore of a live one) or an existing id; `record` is the server state. `gone`: the row does not exist (never created or purged). `rejected`: see `reason`. A closed set: a new status needs a new API version',
});
export type SyncStatus = z.output<typeof SyncStatus>;

/** Why a mutation was rejected. A plain string on the wire, so a later reason doesn't break older clients. */
export const syncRejectReasons = [
  'unknown_entity',
  'invalid_payload',
  'id_conflict',
  'constraint_violation',
  'consent_required',
] as const;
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

/**
 * Optional record fields a client reads only when it says so, so builds installed before the fields existed keep
 * decoding the records (their generated decoders refuse unknown keys). Without the feature, records leave the fields
 * out and a push leaves the stored values as they are. `dishes` (task 3.9): a diary entry's `dishId` and
 * `dishFraction`.
 */
export const SYNC_FEATURES = ['dishes'] as const;
export type SyncFeature = (typeof SYNC_FEATURES)[number];
export const SYNC_FEATURES_HEADER = 'X-Enduva-Sync-Features';

/** The features a request names in `X-Enduva-Sync-Features`, a comma-separated list; unknown names are ignored. */
export function parseSyncFeatures(header: string | undefined): ReadonlySet<SyncFeature> {
  const named = new Set((header ?? '').split(',').map((name) => name.trim().toLowerCase()));
  return new Set(SYNC_FEATURES.filter((feature) => named.has(feature)));
}

export const SyncFeaturesHeader = z.object({
  [SYNC_FEATURES_HEADER]: z.string().max(200).optional().meta({
    description:
      'Comma-separated optional record fields this client reads and writes: `dishes` (a diary entry’s `dishId` and `dishFraction`). Without it, records leave them out and pushes keep their stored values',
    example: 'dishes',
  }),
});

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
