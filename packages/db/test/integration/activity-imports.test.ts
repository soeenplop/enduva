// File imports (supabase/migrations/…_activity_imports_security.sql, task 1.4a): app.submit_activity_import() queues
// the caller's own `awaiting_upload` import and inserts exactly one job for it, however often it is called.
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type Database, type Transaction, withUserTx } from '../../src/index.js';
import { apiUrl, claimsFor, openDatabase, USER_A, USER_B } from './support.js';

/** Rolls back whatever `fn` wrote, so the seed stays intact. */
class Rollback extends Error {}

describe('app.submit_activity_import()', () => {
  let api: Database;
  beforeAll(() => {
    api = openDatabase(apiUrl('pooler'));
  });
  afterAll(async () => {
    await api.$client.end();
  });

  async function asUser<T>(userId: string, fn: (tx: Transaction) => Promise<T>): Promise<T> {
    let result: T | undefined;
    await withUserTx(api, claimsFor(userId), async (tx) => {
      result = await fn(tx);
      throw new Rollback();
    }).catch((error: unknown) => {
      if (!(error instanceof Rollback)) throw error;
    });
    return result as T;
  }
  const create = async (tx: Transaction) =>
    (
      await tx.execute<{ id: string }>(
        sql`insert into app.activity_imports (user_id, time_zone) values (app.current_user_id(), 'UTC') returning id`,
      )
    ).rows[0]!.id;
  const submit = async (tx: Transaction, id: string) =>
    (await tx.execute<{ ok: boolean }>(sql`select app.submit_activity_import(${id}) as ok`)).rows[0]!.ok;
  const status = async (tx: Transaction, id: string) =>
    (await tx.execute<{ status: string }>(sql`select status from app.activity_imports where id = ${id}`)).rows[0]
      ?.status;

  // Each call that queues inserts one job (the function returns whether it did).
  it('queues an awaiting import once and inserts exactly one job', async () => {
    const outcome = await asUser(USER_A, async (tx) => {
      const id = await create(tx);
      const first = await submit(tx, id);
      const second = await submit(tx, id);
      return { first, second, status: await status(tx, id) };
    });
    expect(outcome).toEqual({ first: true, second: false, status: 'queued' });
  });

  it("queues nothing for another user's import or an unknown id", async () => {
    const outcome = await asUser(USER_A, async (tx) => {
      const id = await create(tx);
      // Acting for B in the same transaction, where A's uncommitted import exists.
      const claims = (userId: string) =>
        sql`select set_config('request.jwt.claims', ${JSON.stringify(claimsFor(userId))}, true)`;
      await tx.execute(claims(USER_B));
      const foreign = await submit(tx, id);
      await tx.execute(claims(USER_A));
      return { foreign, unknown: await submit(tx, crypto.randomUUID()), status: await status(tx, id) };
    });
    expect(outcome).toEqual({ foreign: false, unknown: false, status: 'awaiting_upload' });
  });
});
