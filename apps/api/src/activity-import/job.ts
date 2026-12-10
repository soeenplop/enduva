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
import { IMPORT_BUCKET, importObjectPath, UPLOAD_ABANDONED_MINUTES } from './activity-imports.controller.js';
import type { ParseOptions, ParseResult } from './parse.js';
import { ImportError } from './parsed.js';
import { PARSE_TIMEOUT_MS, type ParseInThreadOptions } from './run-parse.js';

export const IMPORT_QUEUE = 'activity-import';

/** What a failed attempt hands pg-boss, which stores it in the job row: a fixed message, no cause, no data. */
export class ImportAttemptFailed extends Error {
  override readonly name = 'ImportAttemptFailed';

  constructor() {
    super('activity import attempt failed');
  }
}

/** What the pg-boss handler needs of a job. */
export interface ImportJob {
  readonly id: string;
  readonly data: ImportJobData;
  readonly retryCount: number;
  readonly retryLimit: number;
}

/**
 * The job boundary. Runs the import; on a failure it reports the original error (to the scrubbed log and error
 * tracking) and hands pg-boss only `ImportAttemptFailed`, so pg-boss retries without storing any detail. On the last
 * attempt it records `internal_error` instead and completes; if even that fails, pg-boss gets `ImportAttemptFailed`
 * and the hourly cleanup reconciles the import.
 */
export async function handleImportJob(
  job: ImportJob,
  run: (data: ImportJobData) => Promise<ImportOutcome>,
  fail: (data: ImportJobData) => Promise<unknown>,
  report: (error: unknown) => void,
): Promise<ImportOutcome> {
  try {
    return await run(job.data);
  } catch (error) {
    report(error);
    if (job.retryCount < job.retryLimit) throw new ImportAttemptFailed();
    try {
      await fail(job.data);
      return 'internal_error';
    } catch (failure) {
      report(failure);
      throw new ImportAttemptFailed();
    }
  }
}

export interface ImportJobData {
  readonly userId: string;
  readonly importId: string;
}

export interface ImportDeps {
  readonly db: Database;
  readonly storage: Storage;
  readonly registry: SyncRegistry;
  /** `parseInThread` in the worker. */
  readonly parse: (bytes: Uint8Array, options: ParseOptions, limits?: ParseInThreadOptions) => Promise<ParseResult>;
}

/** What became of an import. Only these codes are logged: never file content. */
export type ImportOutcome = 'done' | 'duplicate' | 'skipped' | ActivityImportError;

/** Statuses from which an import may still end: a finished one (`done`, `failed`) is never rewritten. */
const OPEN = sql`status in ('queued', 'parsing')`;

const fail = (tx: Transaction, importId: string, error: ActivityImportError) =>
  tx.execute(
    sql`update app.activity_imports set status = 'failed', error = ${error} where id = ${importId} and ${OPEN}`,
  );

/**
 * Marks an unfinished import failed, without needing the consent (a withdrawal is one reason). An import that has
 * already ended keeps its outcome: a stale or retried attempt can't overwrite it.
 */
export const markFailed = (db: Database, { userId, importId }: ImportJobData, error: ActivityImportError) =>
  withWorkerTx(db, userId, (tx) => fail(tx, importId, error));

const DOWNLOAD_TIMEOUT_MS = 30_000;
// Allow cancellation and transaction cleanup before the server timeout.
const TX_CLEANUP_MS = 1_000;

function phaseTimeout(deadline: number, limit: number): number {
  const remaining = Math.floor(deadline - performance.now()) - TX_CLEANUP_MS;
  if (remaining <= 0) throw new ImportError('internal_error');
  return Math.min(limit, remaining);
}

/**
 * Runs one import. A file's own problem is recorded as `failed` with its code and the job completes; anything else
 * (Storage, the database) throws, so pg-boss retries it, and the worker marks it `internal_error` after the last try.
 * A job for an import that has already ended (a retry after the outcome committed) does nothing.
 */
export async function runImport(deps: ImportDeps, job: ImportJobData): Promise<ImportOutcome> {
  const { db } = deps;
  // 1. Claim it, so the status shows `parsing`.
  const claimed = await withHealthDataConsent(db, job.userId, async (tx) => {
    const { rowCount } = await tx.execute(
      sql`update app.activity_imports set status = 'parsing' where id = ${job.importId} and ${OPEN}`,
    );
    return (rowCount ?? 0) > 0;
  });
  if (claimed === undefined) return consentWithdrawn(db, job);
  if (!claimed) return 'skipped';

  // 2. Download, parse, create and record the outcome in one transaction that holds the consent lock throughout, so a
  // withdrawal either comes first (the transaction finds no consent and processes nothing) or waits until it ends
  // (task 0.13a). Bounded like a stream upload (ADR-0003 → Stream sweep); the download and the parse have their own
  // 30 s limits.
  const outcome = await withHealthDataConsent(
    db,
    job.userId,
    async (tx, deadline) => {
      const { rows } = await tx.execute<{ status: string; time_zone: string }>(
        sql`select status, time_zone from app.activity_imports where id = ${job.importId} for update`,
      );
      if (rows[0]?.status !== 'parsing') return 'skipped';
      let parsed: ParseResult;
      let parseTimeout = PARSE_TIMEOUT_MS;
      try {
        const bytes = await deps.storage.download(
          IMPORT_BUCKET,
          importObjectPath(job.userId, job.importId),
          phaseTimeout(deadline, DOWNLOAD_TIMEOUT_MS),
        );
        if (bytes === undefined) throw new ImportError('upload_missing');
        // The bucket refuses larger files; this is a second guard.
        if (bytes.byteLength > ACTIVITY_IMPORT_MAX_BYTES) throw new ImportError('too_large');
        parseTimeout = phaseTimeout(deadline, PARSE_TIMEOUT_MS);
        parsed = await deps.parse(bytes, { timeZone: rows[0].time_zone }, { timeoutMs: parseTimeout });
      } catch (error) {
        if (!(error instanceof ImportError) || error.code === 'internal_error') throw error;
        // A shortened parse can time out because of contention. Retry through the job boundary.
        if (error.code === 'timeout' && parseTimeout < PARSE_TIMEOUT_MS) throw error;
        return failWith(tx, job, error.code);
      }
      return create(tx, deps, job, parsed);
    },
    STREAM_UPLOAD_TX_TIMEOUT_MS,
  );
  return outcome ?? consentWithdrawn(db, job);
}

async function consentWithdrawn(db: Database, job: ImportJobData): Promise<ImportOutcome> {
  await markFailed(db, job, 'consent_required');
  return 'consent_required';
}

async function create(
  tx: Transaction,
  deps: ImportDeps,
  job: ImportJobData,
  { format, data, stream }: ParseResult,
): Promise<ImportOutcome> {
  const done = (activityId: string, duplicate: boolean) =>
    tx.execute(
      sql`update app.activity_imports set status = 'done', format = ${format}, activity_id = ${activityId},
            duplicate = ${duplicate} where id = ${job.importId} and ${OPEN}`,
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
/**
 * A queued or parsing import is reconciled once it has been unchanged this long and has no live job: pg-boss gave up
 * on it (final attempt crashed or expired) without the handler recording an outcome. Its job's retries keep it live.
 */
export const IMPORT_STUCK_MINUTES = 10;
/**
 * Files are swept only once this old, a margin for clock differences between Storage and the worker. A file needs no
 * longer grace: its import row commits before the client gets the upload URL.
 */
export const IMPORT_SWEEP_GRACE_MS = 10 * 60 * 1000;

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

export interface CleanupCounts {
  /** Imports past retention, deleted. */
  readonly imports: number;
  /** Unfinished imports that can't finish any more (expired upload, job gone), failed. */
  readonly reconciled: number;
  /** Files removed: no import names them, or theirs failed. */
  readonly files: number;
}

/**
 * The hourly cleanup (ADR-0003 → File import), each user's rows in a worker transaction for that user:
 *
 * 1. Imports still awaiting their file well after the submit deadline (`UPLOAD_ABANDONED_MINUTES`) fail with
 *    `upload_missing`; queued or parsing
 *    ones whose job is gone (pg-boss exhausted or expired it) fail with `internal_error`.
 * 2. Imports without an activity of their own are deleted after the retention period.
 * 3. Every file whose import is gone or failed is removed: late uploads through an old URL (after a withdrawal or an
 *    account deletion), files of failed imports and anything a failed removal left.
 *
 * `now` is for tests.
 */
export async function cleanUpImports(db: Database, storage: Storage, now = Date.now()): Promise<CleanupCounts> {
  // Acting for no user, the `worker_retention_scan` policy shows exactly the imports due for 1 or 2.
  const dueUsers = await withWorkerScanTx(db, async (tx) => {
    const { rows } = await tx.execute<{ user_id: string }>(sql`select distinct user_id from app.activity_imports`);
    return rows.map((row) => row.user_id);
  });
  let imports = 0;
  let reconciled = 0;
  for (const userId of dueUsers)
    await withWorkerTx(db, userId, async (tx) => {
      const expired = await tx.execute(
        sql`update app.activity_imports set status = 'failed', error = 'upload_missing'
            where status = 'awaiting_upload'
              and created_at < now() - make_interval(mins => ${UPLOAD_ABANDONED_MINUTES})`,
      );
      const stuck = await tx.execute(
        sql`update app.activity_imports i set status = 'failed', error = 'internal_error'
            where i.status in ('queued', 'parsing')
              and i.updated_at < now() - make_interval(mins => ${IMPORT_STUCK_MINUTES})
              and not exists (select from pgboss.job j where j.name = ${IMPORT_QUEUE}
                                and j.data ->> 'importId' = i.id::text and j.state in ('created', 'retry', 'active'))`,
      );
      reconciled += (expired.rowCount ?? 0) + (stuck.rowCount ?? 0);
      const deleted = await tx.execute(
        sql`delete from app.activity_imports where (activity_id is null or duplicate)
              and created_at < now() - make_interval(days => ${IMPORT_RETENTION_DAYS})`,
      );
      imports += deleted.rowCount ?? 0;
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
    const kept = await withWorkerTx(db, userId, async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(
        sql`select id from app.activity_imports where status <> 'failed'
              and id = any(${`{${files.map((f) => f.importId).join(',')}}`}::uuid[])`,
      );
      return new Set(rows.map((row) => row.id));
    });
    for (const file of files) if (!kept.has(file.importId)) stale.push(file.path);
  }
  if (stale.length > 0) await storage.remove(IMPORT_BUCKET, stale);
  return { imports, reconciled, files: stale.length };
}
