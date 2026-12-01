// The deletion log (supabase/migrations/…_account_deletion_security.sql, task 0.13b): the API records and reads only
// its own user's deletion, the worker sees every pending deletion but completes only the one of the user it acts for, and
// nobody deletes a row.
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type Database, type Transaction, withUserTx, withWorkerScanTx, withWorkerTx } from '../../src/index.js';
import {
  adminUrl,
  apiUrl,
  attempt,
  claimsFor,
  openDatabase,
  rolledBack,
  USER_A,
  USER_B,
  workerUrl,
} from './support.js';

const rowCount = async (tx: Transaction, statement: ReturnType<typeof sql>) =>
  (await tx.execute(statement)).rowCount ?? 0;

describe('app.account_deletions', () => {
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

  it('lets the API record its own user’s deletion, not another user’s', async () => {
    const asA = <T>(fn: (tx: Transaction) => Promise<T>) =>
      rolledBack((run) => withUserTx(api, claimsFor(USER_A), run), fn);
    expect(
      await attempt(() =>
        asA((tx) => rowCount(tx, sql`insert into app.account_deletions (user_id) values (${USER_A})`)),
      ),
    ).toEqual({ rows: 1 });
    expect(
      await attempt(() =>
        asA((tx) => rowCount(tx, sql`insert into app.account_deletions (user_id) values (${USER_B})`)),
      ),
    ).toEqual({ denied: true });
    expect(
      await attempt(() =>
        asA((tx) =>
          rowCount(tx, sql`insert into app.account_deletions (user_id, completed_at) values (${USER_A}, now())`),
        ),
      ),
    ).toEqual({ denied: true });
  });

  it('lets the worker record its own user’s deletion (from the privacy event log), not another user’s', async () => {
    const asA = <T>(fn: (tx: Transaction) => Promise<T>) => rolledBack((run) => withWorkerTx(worker, USER_A, run), fn);
    expect(
      await attempt(() =>
        asA((tx) => rowCount(tx, sql`insert into app.account_deletions (user_id) values (${USER_A})`)),
      ),
    ).toEqual({ rows: 1 });
    for (const statement of [
      sql`insert into app.account_deletions (user_id) values (${USER_B})`,
      sql`insert into app.account_deletions (user_id, requested_at) values (${USER_A}, now())`,
      sql`insert into app.account_deletions (user_id, completed_at) values (${USER_A}, now())`,
    ])
      expect(await attempt(() => asA((tx) => rowCount(tx, statement)))).toEqual({ denied: true });
  });

  it('shows the API only its own user’s deletion, the worker every pending one, and lets it complete only its own user’s', async () => {
    // Committed rows are needed across connections; they are removed again at the end.
    await admin.execute(
      sql`insert into app.account_deletions (user_id, completed_at) values (${USER_A}, null), (${USER_B}, now())`,
    );
    try {
      const pending = await withWorkerScanTx(
        worker,
        async (tx) =>
          (
            await tx.execute<{ user_id: string }>(
              sql`select user_id from app.account_deletions where user_id in (${USER_A}, ${USER_B})`,
            )
          ).rows,
      );
      expect(pending).toEqual([{ user_id: USER_A }]);
      const seenByApi = await withUserTx(
        api,
        claimsFor(USER_B),
        async (tx) => (await tx.execute<{ user_id: string }>(sql`select user_id from app.account_deletions`)).rows,
      );
      expect(seenByApi).toEqual([{ user_id: USER_B }]);
      const asB = <T>(fn: (tx: Transaction) => Promise<T>) =>
        rolledBack((run) => withWorkerTx(worker, USER_B, run), fn);
      expect(
        await asB((tx) =>
          rowCount(tx, sql`update app.account_deletions set completed_at = now() where user_id = ${USER_A}`),
        ),
      ).toBe(0);
      const asA = <T>(fn: (tx: Transaction) => Promise<T>) =>
        rolledBack((run) => withWorkerTx(worker, USER_A, run), fn);
      expect(await asA((tx) => rowCount(tx, sql`update app.account_deletions set completed_at = now()`))).toBe(1);
      expect(
        await attempt(() => asA((tx) => rowCount(tx, sql`update app.account_deletions set requested_at = now()`))),
      ).toEqual({ denied: true });
    } finally {
      await admin.execute(sql`delete from app.account_deletions where user_id in (${USER_A}, ${USER_B})`);
    }
  });
});
