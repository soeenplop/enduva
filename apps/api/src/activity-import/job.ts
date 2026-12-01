// The `activity-import` job (task 1.4a, ADR-0003 → File import): parses a submitted file and creates its activity
// through the sync push and the stream upload's code path, then records the outcome on the import row.
import { ACTIVITY_IMPORT_MAX_BYTES, type ActivityData, type ActivityImportError } from '@enduva/contracts';
import { type Database, type Transaction, withWorkerScanTx, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { STREAM_UPLOAD_TX_TIMEOUT_MS, writeStream } from '../activities/streams.js';
import { withHealthDataConsent } from '../consent/consent.js';
import type { Storage } from '../storage/storage.js';
import type { SyncEntity, SyncRegistry } from '../sync/entity.js';
import type { PurgeObjects } from '../sync/purge.js';
import { push } from '../sync/push.js';
import { IMPORT_BUCKET, importObjectPath } from './activity-imports.controller.js';
import type { ParseOptions, ParseResult } from './parse.js';
import { ImportError } from './parsed.js';

export const IMPORT_QUEUE = 'activity-import';

export interface ImportJobData {
  readonly userId: string;
  readonly importId: string;
}

export interface ImportDeps {
  readonly db: Database;
  readonly storage: Storage;
  readonly registry: SyncRegistry;
  /** `parseInThread` in the worker. */
  readonly parse: (bytes: Uint8Array, options: ParseOptions) => Promise<ParseResult>;
}

/** What became of an import. Only these codes are logged: never file content. */
export type ImportOutcome = 'done' | 'duplicate' | 'skipped' | ActivityImportError;

const fail = (tx: Transaction, importId: string, error: ActivityImportError) =>
  tx.execute(sql`update app.activity_imports set status = 'failed', error = ${error} where id = ${importId}`);

/** Marks the import failed, without needing the consent (a withdrawal is one reason). */
export const markFailed = (db: Database, { userId, importId }: ImportJobData, error: ActivityImportError) =>
  withWorkerTx(db, userId, (tx) => fail(tx, importId, error));

/**
 * Runs one import. A file's own problem is recorded as `failed` with its code and the job completes; anything else
 * (Storage, the database) throws, so pg-boss retries it, and the worker marks it `internal_error` after the last try.
 * A job for an import that is already finished (a retry after the outcome committed) does nothing.
 */
export async function runImport(deps: ImportDeps, job: ImportJobData): Promise<ImportOutcome> {
  const { db, storage } = deps;
  // 1. Claim it, while the consent holds. Nothing slow happens in a transaction.
  const claimed = await withHealthDataConsent(db, job.userId, async (tx) => {
    const { rows } = await tx.execute<{ time_zone: string }>(
      sql`update app.activity_imports set status = 'parsing'
          where id = ${job.importId} and status in ('queued', 'parsing') returning time_zone`,
    );
    return rows[0] ?? null;
  });
  if (claimed === undefined) {
    await markFailed(db, job, 'consent_required');
    return 'consent_required';
  }
  if (claimed === null) return 'skipped';

  // 2. Fetch and parse, outside any transaction. The bucket refuses larger files; this is a second guard.
  const bytes = await storage.download(IMPORT_BUCKET, importObjectPath(job.userId, job.importId));
  let parsed: ParseResult;
  try {
    if (bytes === undefined) throw new ImportError('upload_missing');
    if (bytes.byteLength > ACTIVITY_IMPORT_MAX_BYTES) throw new ImportError('too_large');
    parsed = await deps.parse(bytes, { timeZone: claimed.time_zone });
  } catch (error) {
    if (!(error instanceof ImportError) || error.code === 'internal_error') throw error;
    await markFailed(db, job, error.code);
    return error.code;
  }

  // 3. Create the activity and its stream, and record the outcome, in one transaction while the consent holds.
  const outcome = await withHealthDataConsent(db, job.userId, (tx) => create(tx, deps, job, parsed));
  if (outcome === undefined) {
    await markFailed(db, job, 'consent_required');
    return 'consent_required';
  }
  return outcome;
}

async function create(
  tx: Transaction,
  deps: ImportDeps,
  job: ImportJobData,
  { format, data, stream }: ParseResult,
): Promise<ImportOutcome> {
  // Bounded like a stream upload, so the stream sweep's grace period outlasts it (ADR-0003 → Stream sweep).
  await tx.execute(sql`select set_config('transaction_timeout', ${`${STREAM_UPLOAD_TX_TIMEOUT_MS}ms`}, true)`);
  const { rows: current } = await tx.execute<{ status: string }>(
    sql`select status from app.activity_imports where id = ${job.importId} for update`,
  );
  if (current[0]?.status !== 'parsing') return 'skipped';
  const done = (activityId: string, duplicate: boolean) =>
    tx.execute(
      sql`update app.activity_imports set status = 'done', format = ${format}, activity_id = ${activityId},
            duplicate = ${duplicate} where id = ${job.importId}`,
    );

  const existing = await sameActivity(tx, data);
  if (existing === undefined) {
    // The device sync's own path: the import id is the activity id and the mutation id, so it applies once.
    const [result] = await push(tx, deps.registry, [
      { mutationId: job.importId, entity: 'activity', entityId: job.importId, op: 'upsert', payload: data },
    ]);
    if (result?.status === 'applied') {
      const { rows } = await tx.execute<{ id: string; user_id: string; sport: ActivityData['sport'] }>(
        sql`select id, user_id, sport from app.activities where id = ${job.importId} for share`,
      );
      await writeStream(tx, deps.storage, rows[0]!, stream);
      await done(rows[0]!.id, false);
      return 'done';
    }
    if (result?.reason === 'consent_required') return failWith(tx, job, 'consent_required');
    // A file imported concurrently by another job wins the unique (source, external id); this one is its duplicate.
    const raced = result?.reason === 'constraint_violation' ? await sameActivity(tx, data) : undefined;
    if (raced === undefined) return failWith(tx, job, 'invalid_file');
    return duplicateOf(raced);
  }
  return duplicateOf(existing);

  async function duplicateOf(activity: { id: string; deleted: boolean }): Promise<ImportOutcome> {
    if (activity.deleted) return failWith(tx, job, 'deleted_duplicate');
    await done(activity.id, true);
    return 'duplicate';
  }
}

async function failWith(tx: Transaction, job: ImportJobData, error: ActivityImportError): Promise<ImportOutcome> {
  await fail(tx, job.importId, error);
  return error;
}

/** The user's activity with the same source and external id (tombstones included), if any. */
async function sameActivity(
  tx: Transaction,
  data: ActivityData,
): Promise<{ id: string; deleted: boolean } | undefined> {
  const { rows } = await tx.execute<{ id: string; deleted: boolean }>(
    sql`select id, deleted_at is not null as deleted from app.activities
        where user_id = app.current_user_id() and source = ${data.source} and external_id = ${data.externalId}`,
  );
  return rows[0];
}

// Retention (ADR-0003 → File import) ---------------------------------------------------------------------------------

/** Imports without an activity of their own (failed, duplicates, never uploaded) are deleted after this long. */
export const IMPORT_RETENTION_DAYS = 30;
/** Files no import row names are removed after this grace, far longer than a signed upload URL lives. */
export const IMPORT_SWEEP_GRACE_MS = 3 * 60 * 60 * 1000;

/**
 * The sync purge's hook for imported files: when an activity's tombstone is purged, the imports that created it go
 * in the same transaction, and their files after the commit. A removal that fails leaves files the sweep removes.
 */
export const purgedImportFiles = (storage: Storage): PurgeObjects => ({
  async collect(tx, entity: SyncEntity, ids) {
    if (entity.name !== 'activity') return [];
    const { rows } = await tx.execute<{ user_id: string; id: string }>(
      sql`delete from app.activity_imports where activity_id = any(${`{${ids.join(',')}}`}::uuid[]) and not duplicate
          returning user_id, id`,
    );
    return rows.map((row) => importObjectPath(row.user_id, row.id));
  },
  remove: (keys) => storage.remove(IMPORT_BUCKET, keys),
});

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const IMPORT_PATH = new RegExp(`^(${UUID})/(${UUID})$`);

/**
 * Deletes the imports past retention, then removes every file older than the grace that no import row names (theirs,
 * and any a failed removal left). Each user's rows are read and deleted in a worker transaction for that user.
 * Returns how many rows and files went. `now` is for tests.
 */
export async function cleanUpImports(
  db: Database,
  storage: Storage,
  now = Date.now(),
): Promise<{ imports: number; files: number }> {
  // Acting for no user, the `worker_retention_scan` policy shows exactly the expired imports.
  const expiredUsers = await withWorkerScanTx(db, async (tx) => {
    const { rows } = await tx.execute<{ user_id: string }>(sql`select distinct user_id from app.activity_imports`);
    return rows.map((row) => row.user_id);
  });
  let imports = 0;
  for (const userId of expiredUsers)
    imports += await withWorkerTx(db, userId, async (tx) => {
      const { rowCount } = await tx.execute(
        sql`delete from app.activity_imports where (activity_id is null or duplicate)
              and created_at < now() - make_interval(days => ${IMPORT_RETENTION_DAYS})`,
      );
      return rowCount ?? 0;
    });

  const byUser = new Map<string, { path: string; importId: string }[]>();
  const stale: string[] = [];
  for (const { path, updatedAt } of await storage.listAll(IMPORT_BUCKET)) {
    if (now - updatedAt.getTime() < IMPORT_SWEEP_GRACE_MS) continue;
    const [, userId, importId] = IMPORT_PATH.exec(path) ?? [];
    if (userId === undefined || importId === undefined) stale.push(path);
    else byUser.set(userId, [...(byUser.get(userId) ?? []), { path, importId }]);
  }
  for (const [userId, files] of byUser) {
    const named = await withWorkerTx(db, userId, async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(
        sql`select id from app.activity_imports where id = any(${`{${files.map((f) => f.importId).join(',')}}`}::uuid[])`,
      );
      return new Set(rows.map((row) => row.id));
    });
    for (const file of files) if (!named.has(file.importId)) stale.push(file.path);
  }
  if (stale.length > 0) await storage.remove(IMPORT_BUCKET, stale);
  return { imports, files: stale.length };
}
