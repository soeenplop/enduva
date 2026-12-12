import type { SyncPullResponse, SyncSnapshotResponse } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql, type SQL } from 'drizzle-orm';

import { hasActiveConsent } from '../consent/consent.js';
import { ProblemException } from '../problem/problem.js';
import { healthDataVisible, type SyncRegistry, type SyncRow, tableOf, toRecord } from './entity.js';
import { type Cursor, decodeCursor, decodePage, encodeCursor, encodePage } from './tokens.js';

// Pull and snapshot (ADR-0004). Both read every registered entity table in one query; entity names compare in the
// "C" collation, so the order of `(change_seq, entity, id)` doesn't depend on the database's locale.

interface FeedRow extends Record<string, unknown> {
  readonly entity: string;
  readonly change_seq: string;
  readonly row: SyncRow;
}

/**
 * One `select` per entity, `union all`, each with the given condition on its table `t`. Without `health`, health-data
 * entities contribute their tombstones only.
 */
function union(registry: SyncRegistry, where: SQL, health: boolean): SQL | undefined {
  const parts = registry.all().map(
    (entity) =>
      sql`select ${entity.name}::text collate "C" as entity, t.id, t.change_seq, to_jsonb(t) as row
            from ${tableOf(entity)} t where t.user_id = app.current_user_id() and ${where}
            ${health || entity.healthData !== true ? sql`` : sql`and t.deleted_at is not null`}`,
  );
  return parts.length === 0 ? undefined : sql.join(parts, sql` union all `);
}

function records(registry: SyncRegistry, rows: readonly FeedRow[]) {
  return rows.map((row) => {
    const entity = registry.get(row.entity);
    if (entity === undefined) throw new Error('A feed row of an unregistered entity');
    return toRecord(entity, row.row);
  });
}

export async function pull(
  tx: Transaction,
  registry: SyncRegistry,
  token: string | undefined,
  limit: number,
): Promise<SyncPullResponse> {
  const cursor: Cursor = token === undefined ? { seq: 0 } : decodeCursor(token);
  // Lock the active consent row (`for share`) through result construction so a concurrent withdrawal waits for this
  // pull instead of committing before the fetched rows are returned. A cursor that went past hidden health data can't
  // continue once it is visible: the client resyncs.
  const health = await hasActiveConsent(tx, 'health_data');
  if (cursor.hidden === true && health) throw new ProblemException('sync_cursor_expired');
  const after =
    cursor.entity === undefined || cursor.id === undefined
      ? sql`f.change_seq > ${cursor.seq}`
      : sql`(f.change_seq, f.entity, f.id) > (${cursor.seq}, ${cursor.entity}::text collate "C", ${cursor.id}::uuid)`;
  const all = union(registry, sql`t.change_seq >= ${cursor.seq}`, health);
  const rows =
    all === undefined
      ? []
      : (
          await tx.execute<FeedRow>(
            sql`select f.entity, f.change_seq, f.row from (${all}) f where ${after}
                order by f.change_seq, f.entity, f.id limit ${limit + 1}`,
          )
        ).rows;

  // Checked after reading the rows: a purge that commits in between makes this a 410 the client recovers from,
  // never a page that silently lacks a purged delete (ADR-0004 → Tombstones).
  const { rows: state } = await tx.execute<{ purged_seq: string }>(
    sql`select coalesce(max(purged_seq), 0) as purged_seq from app.sync_state`,
  );
  // An end-of-sequence cursor (the snapshot's) has seen all of its sequence; a row cursor may be partway through it,
  // and a later-sorting tombstone of that sequence may be among the purged rows, so it expires at the mark too.
  const purged = Number(state[0]?.purged_seq ?? 0);
  if (cursor.entity === undefined ? cursor.seq < purged : cursor.seq <= purged)
    throw new ProblemException('sync_cursor_expired');

  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const next = {
    ...(last === undefined ? cursor : { seq: Number(last.change_seq), entity: last.entity, id: last.row.id }),
    ...(health ? {} : { hidden: true }),
  };
  return { changes: records(registry, page), cursor: encodeCursor(next), hasMore: rows.length > limit };
}

/**
 * One page of the full resync. Every page returns live rows with `change_seq ≤ watermark` only; anything written
 * after the watermark reaches the client through the pull from the last page's cursor (ADR-0004 → Full resync).
 * Run it in a `REPEATABLE READ` transaction, so the first page reads the watermark and the rows in one snapshot.
 */
export async function snapshotPage(
  tx: Transaction,
  registry: SyncRegistry,
  token: string | undefined,
  limit: number,
): Promise<SyncSnapshotResponse> {
  const position = token === undefined ? undefined : decodePage(token);
  let watermark = position?.watermark;
  if (watermark === undefined) {
    const { rows } = await tx.execute<{ last_seq: string }>(
      sql`select coalesce(max(last_seq), 0) as last_seq from app.sync_state`,
    );
    watermark = Number(rows[0]?.last_seq ?? 0);
  }
  const after =
    position === undefined
      ? sql`true`
      : sql`(f.entity, f.id) > (${position.entity}::text collate "C", ${position.id}::uuid)`;
  // Hidden from the first page on stays hidden on the later ones; the final cursor then expires on a new grant.
  const health = position?.hidden !== true && (await healthDataVisible(tx));
  const all = union(registry, sql`t.deleted_at is null and t.change_seq <= ${watermark}`, health);
  const rows =
    all === undefined
      ? []
      : (
          await tx.execute<FeedRow>(
            sql`select f.entity, f.change_seq, f.row from (${all}) f where ${after}
                order by f.entity, f.id limit ${limit + 1}`,
          )
        ).rows;

  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const more = rows.length > limit && last !== undefined;
  return {
    records: records(registry, page),
    nextPage: more ? encodePage({ watermark, entity: last.entity, id: last.row.id, hidden: !health }) : null,
    cursor: more ? null : encodeCursor({ seq: watermark, hidden: !health }),
  };
}
