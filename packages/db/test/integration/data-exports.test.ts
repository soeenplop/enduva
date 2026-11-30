// Data exports (supabase/migrations/…_data_exports_security.sql, task 0.13c): one pending export per user, and the
// worker sees the exports to build or expire across users only when it acts for no user.
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type Database, type Transaction, withUserTx, withWorkerScanTx, withWorkerTx } from '../../src/index.js';
import { adminUrl, apiUrl, claimsFor, openDatabase, pgCode, rolledBack, USER_A, USER_B, workerUrl } from './support.js';

const rowCount = async (tx: Transaction, statement: ReturnType<typeof sql>) =>
  (await tx.execute(statement)).rowCount ?? 0;

describe('app.data_exports', () => {
  let admin: Database;
  let api: Database;
  let worker: Database;
  beforeAll(() => {
    admin = openDatabase(adminUrl());
    api = openDatabase(apiUrl('pooler'));
    worker = openDatabase(workerUrl('direct'));
  });
  afterAll(async () => {
    await Promise.all([admin.$client.end(), api.$client.end(), worker.$client.end()]);
  });

  it('allows one pending export per user', async () => {
    const second = await rolledBack(
      (run) => withUserTx(api, claimsFor(USER_A), run),
      async (tx) => {
        expect(await rowCount(tx, sql`insert into app.data_exports (user_id) values (${USER_A})`)).toBe(1);
        return tx.execute(sql`insert into app.data_exports (user_id) values (${USER_A})`).then(
          () => 'inserted',
          (error: unknown) => pgCode(error),
        );
      },
    );
    // unique_violation on data_exports_one_pending_key
    expect(second).toBe('23505');
  });

  it('shows the worker pending and expired exports of every user only in a scan, not when acting for a user', async () => {
    // Committed rows are needed across connections; they are removed again at the end.
    const { rows: created } = await admin.execute<{ id: string }>(
      sql`insert into app.data_exports (user_id, status, completed_at, expires_at)
          values (${USER_A}, 'pending', null, null), (${USER_B}, 'ready', now(), now() - interval '1 minute'),
                 (${USER_B}, 'ready', now(), now() + interval '1 day')
          returning id`,
    );
    const ids = created.map((row) => row.id);
    const inIds = sql`id in (${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`;
    try {
      const scanned = await withWorkerScanTx(
        worker,
        async (tx) =>
          (
            await tx.execute<{ user_id: string; status: string }>(
              sql`select user_id, status from app.data_exports where ${inIds} order by user_id`,
            )
          ).rows,
      );
      expect(scanned).toEqual([
        { user_id: USER_A, status: 'pending' },
        { user_id: USER_B, status: 'ready' },
      ]);
      const seenAsA = await withWorkerTx(
        worker,
        USER_A,
        async (tx) =>
          (await tx.execute<{ user_id: string }>(sql`select distinct user_id from app.data_exports where ${inIds}`))
            .rows,
      );
      expect(seenAsA).toEqual([{ user_id: USER_A }]);
    } finally {
      await admin.execute(sql`delete from app.data_exports where ${inIds}`);
    }
  });
});
