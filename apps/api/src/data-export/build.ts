// Data export, worker side (task 0.13c). `POST /v1/me/export` inserts a pending app.data_exports row; the worker
// builds the ZIP here, stores it in the private `exports` bucket and marks the row ready, and expires it later. The
// API streams the ZIP to the user (`GET /v1/me/export/download`). Nothing here logs personal or health data.
import { type Database, withWorkerScanTx, withWorkerTx } from '@enduva/db';
import { type SQL, sql } from 'drizzle-orm';
import { strToU8, zipSync, type Zippable } from 'fflate';

import { withActiveUser } from '../account-deletion/purge.js';
import type { Storage } from '../storage/storage.js';
import {
  EXPORT_BUCKET,
  EXPORT_TTL_HOURS,
  EXPORTED_TABLES,
  exportObjectPath,
  OMITTED_COLUMNS,
  OWNED_ROWS,
} from './inventory.js';

export interface ExportDeps {
  readonly db: Database;
  readonly storage: Storage;
}

type ExportRow = {
  readonly id: string;
  readonly user_id: string;
};

/** The user's rows of every exported table, as JSON arrays. Undefined if the account isn't active (any more). */
async function readTables(db: Database, userId: string): Promise<Record<string, unknown[]> | undefined> {
  return withActiveUser(db, userId, async (tx) => {
    const tables: Record<string, unknown[]> = {};
    for (const table of EXPORTED_TABLES) {
      // RLS (`own_rows`) limits every read to the user, OWNED_ROWS to the user's own rows of tables that also show
      // shared ones; Postgres renders the rows as JSON (ISO timestamps).
      // As an array literal (`{a,b}`); the names and filters are constants in inventory.ts.
      const omitted = `{${(OMITTED_COLUMNS[table] ?? []).join(',')}}`;
      const owned = OWNED_ROWS[table];
      const { rows } = await tx.execute<{ rows: unknown[] }>(
        sql`select coalesce(json_agg(to_jsonb(t) - ${omitted}::text[]), '[]'::json) as rows
            from ${sql.identifier('app')}.${sql.identifier(table)} t
            ${owned === undefined ? sql`` : sql`where ${sql.raw(owned)}`}`,
      );
      tables[table] = rows[0]?.rows ?? [];
    }
    return tables;
  });
}

/** The ZIP: `manifest.json`, `data/<table>.json` and `files/<bucket>/<path>` (the path below `<user_id>/`). */
async function buildZip(storage: Storage, userId: string, tables: Record<string, unknown[]>): Promise<Uint8Array> {
  const entries: Zippable = {};
  for (const [table, rows] of Object.entries(tables))
    entries[`data/${table}.json`] = strToU8(JSON.stringify(rows, null, 2));
  const files: string[] = [];
  for (const bucket of await storage.listBuckets()) {
    if (bucket === EXPORT_BUCKET) continue;
    for (const path of await storage.listObjects(bucket, userId)) {
      const body = await storage.download(bucket, path);
      if (body === undefined) continue;
      const name = `files/${bucket}/${path.slice(userId.length + 1)}`;
      entries[name] = [body, { level: 0 }];
      files.push(name);
    }
  }
  const manifest = {
    format: 'enduva-export-1',
    exportedAt: new Date().toISOString(),
    tables: Object.fromEntries(Object.entries(tables).map(([table, rows]) => [`data/${table}.json`, rows.length])),
    files,
  };
  entries['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2));
  return zipSync(entries, { level: 6 });
}

/**
 * Builds one pending export: reads the user's rows and Storage objects, uploads the ZIP and marks the export ready
 * for `EXPORT_TTL_HOURS`. If the account is deleted meanwhile, nothing is kept: the purge took the row, and the
 * upload is removed again. On an error the export is marked failed, so the user can request a new one, and its
 * object is removed (`discardFailed`): Storage may have kept the upload although the call failed.
 */
export async function buildExport(deps: ExportDeps, { id, user_id: userId }: ExportRow): Promise<void> {
  const path = exportObjectPath(userId, id);
  try {
    const tables = await readTables(deps.db, userId);
    if (tables === undefined) return;
    await deps.storage.upload(EXPORT_BUCKET, path, await buildZip(deps.storage, userId, tables), 'application/zip');
    const marked = await withActiveUser(deps.db, userId, (tx) =>
      tx.execute(
        sql`update app.data_exports
            set status = 'ready', completed_at = now(), expires_at = now() + make_interval(hours => ${EXPORT_TTL_HOURS})
            where id = ${id} and status = 'pending'`,
      ),
    );
    if ((marked?.rowCount ?? 0) === 0) await deps.storage.remove(EXPORT_BUCKET, [path]);
  } catch (error) {
    await discardFailed(deps, { id, user_id: userId });
    throw error;
  }
}

/**
 * After a failed build: marks a still-pending export failed with `expires_at = now()`, which puts its object on the
 * cleanup scan (`runExports`), then tries to remove the object right away. If the ready update did commit (only its
 * answer was lost), the row isn't pending, so nothing changes and its ZIP stays. A failed removal is retried by the
 * scan, so no ZIP is left behind.
 */
async function discardFailed(deps: ExportDeps, row: ExportRow): Promise<void> {
  const { rowCount } = await withWorkerTx(deps.db, row.user_id, (tx) =>
    tx.execute(
      sql`update app.data_exports set status = 'failed', completed_at = now(), expires_at = now()
          where id = ${row.id} and status = 'pending'`,
    ),
  );
  if ((rowCount ?? 0) > 0) await removeFailed(deps, row).catch(() => undefined);
}

/** Deletes a failed export's object, then clears `expires_at`, which takes it off the cleanup scan. */
async function removeFailed(deps: ExportDeps, { id, user_id: userId }: ExportRow): Promise<void> {
  await deps.storage.remove(EXPORT_BUCKET, [exportObjectPath(userId, id)]);
  await withWorkerTx(deps.db, userId, (tx) =>
    tx.execute(sql`update app.data_exports set expires_at = null where id = ${id} and status = 'failed'`),
  );
}

/** Deletes the ZIP of one expired export and marks it expired. */
export async function expireExport(deps: ExportDeps, { id, user_id: userId }: ExportRow): Promise<void> {
  await deps.storage.remove(EXPORT_BUCKET, [exportObjectPath(userId, id)]);
  await withWorkerTx(deps.db, userId, (tx) =>
    tx.execute(sql`update app.data_exports set status = 'expired' where id = ${id} and status = 'ready'`),
  );
}

/**
 * Builds every pending export, expires every overdue one and removes the objects of failed ones, oldest first, at
 * most `limit` each, then sweeps orphans unless `pauseOrphanSweep`. A failure is reported and the others go on; a
 * failed build is marked failed, a failed expiry or removal is retried on the next run. The worker pauses the orphan
 * sweep while the cutover guard is set (ADR-0010): the old database's ready exports have no row here, so their ZIPs
 * in the shared bucket would look orphaned and a rollback would find them gone. The row-driven steps go on.
 */
export async function runExports(
  deps: ExportDeps,
  onError: (error: unknown) => void,
  { limit = 10, pauseOrphanSweep = false }: { limit?: number; pauseOrphanSweep?: boolean } = {},
): Promise<{ built: number; expired: number }> {
  const scan = (query: SQL) =>
    withWorkerScanTx(deps.db, async (tx) => (await tx.execute<ExportRow>(sql`${query} limit ${limit}`)).rows);
  const pending = await scan(
    sql`select id, user_id from app.data_exports where status = 'pending' order by requested_at`,
  );
  const overdue = await scan(
    sql`select id, user_id from app.data_exports where status = 'ready' and expires_at <= now() order by expires_at`,
  );
  const failed = await scan(
    sql`select id, user_id from app.data_exports where status = 'failed' and expires_at <= now() order by expires_at`,
  );
  let built = 0;
  let expired = 0;
  for (const row of pending) {
    try {
      await buildExport(deps, row);
      built += 1;
    } catch (error) {
      onError(error);
    }
  }
  for (const row of overdue) {
    try {
      await expireExport(deps, row);
      expired += 1;
    } catch (error) {
      onError(error);
    }
  }
  for (const row of failed) {
    try {
      await removeFailed(deps, row);
    } catch (error) {
      onError(error);
    }
  }
  if (!pauseOrphanSweep) {
    try {
      await sweepOrphans(deps);
    } catch (error) {
      onError(error);
    }
  }
  return { built, expired };
}

/** How old an object in `exports` must be before the sweep may delete it: longer than any build takes. */
export const ORPHAN_GRACE_MS = 60 * 60 * 1000;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const EXPORT_PATH = new RegExp(`^(${UUID})/(${UUID})\\.zip$`);

/**
 * The backstop for every ZIP the row states miss (an upload that committed after its build had failed and been
 * cleaned up, a crash between upload and update): deletes each object in `exports` older than `ORPHAN_GRACE_MS` that
 * doesn't belong to a ready, unexpired export. Each object is checked in a worker transaction for the user in its path,
 * so the row is read through `own_rows`; a path that isn't `<user_id>/<export_id>.zip` belongs to nothing. Returns the
 * number of objects deleted. `now` is for tests.
 */
export async function sweepOrphans(deps: ExportDeps, now = Date.now()): Promise<number> {
  const orphans: string[] = [];
  for (const { path, updatedAt } of await deps.storage.listAll(EXPORT_BUCKET)) {
    if (now - updatedAt.getTime() < ORPHAN_GRACE_MS) continue;
    const [, userId, id] = EXPORT_PATH.exec(path) ?? [];
    const live =
      userId !== undefined &&
      id !== undefined &&
      (await withWorkerTx(deps.db, userId, async (tx) => {
        const { rows } = await tx.execute(
          sql`select 1 from app.data_exports where id = ${id}::uuid and status = 'ready' and expires_at > now()`,
        );
        return rows.length > 0;
      }));
    if (!live) orphans.push(path);
  }
  if (orphans.length > 0) await deps.storage.remove(EXPORT_BUCKET, orphans);
  return orphans.length;
}
