// Sign in with Apple (supabase/migrations/…_apple_tokens_security.sql, task 0.14): app.apple_subject() tells the API
// the `sub` of the user's own Apple identity and nobody else's, and only the API may call it.
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type Database, withUserTx, withWorkerTx } from '../../src/index.js';
import { apiUrl, claimsFor, openDatabase, pgCode, USER_A, USER_B, workerUrl } from './support.js';

describe('app.apple_subject()', () => {
  let api: Database;
  let worker: Database;
  beforeAll(() => {
    api = openDatabase(apiUrl('pooler'));
    worker = openDatabase(workerUrl('direct'));
  });
  afterAll(async () => {
    await Promise.all([api.$client.end(), worker.$client.end()]);
  });

  const subjectFor = (userId: string) =>
    withUserTx(api, claimsFor(userId), async (tx) => {
      const { rows } = await tx.execute<{ sub: string | null }>(sql`select app.apple_subject() as sub`);
      return rows[0]?.sub;
    });

  it("returns the user's own Apple subject, or null without an Apple identity", async () => {
    expect(await subjectFor(USER_B)).toBe('000123.seed-apple-b.0001');
    expect(await subjectFor(USER_A)).toBeNull();
  });

  it('is not callable by the worker', async () => {
    const code = await withWorkerTx(worker, USER_B, (tx) => tx.execute(sql`select app.apple_subject()`)).then(
      () => 'allowed',
      (error: unknown) => pgCode(error),
    );
    expect(code).toBe('42501');
  });
});
