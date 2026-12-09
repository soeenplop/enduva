// VO2max readings (task 1.13): a source's sample is imported once. The unique index on (user_id, source, external_id)
// also covers tombstones, so a deleted sample can't come back under a new row id. The cross-tenant matrix and the
// synced-table checklist cover the table itself (cross-tenant.test.ts, sync.test.ts).
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { withUserTx, type Database } from '../../src/index.js';
import { apiUrl, claimsFor, openDatabase, pgCode, rolledBack, USER_A } from './support.js';

const reading = (externalId: string) =>
  sql`insert into app.vo2max_readings (id, user_id, measured_at, time_zone, value, source, external_id)
      values (gen_random_uuid(), ${USER_A}, now(), 'Europe/Berlin', 48.5, 'apple_health', ${externalId})`;

describe('vo2max readings table', () => {
  let api: Database;
  beforeAll(() => {
    api = openDatabase(apiUrl('pooler'));
  });
  afterAll(async () => {
    await api.$client.end();
  });

  const run = (statements: readonly SQL[]) =>
    rolledBack(
      (fn) => withUserTx(api, claimsFor(USER_A), fn),
      async (tx) => {
        try {
          for (const statement of statements) await tx.execute(statement);
          return 'ok';
        } catch (error) {
          return pgCode(error);
        }
      },
    );

  it('stores a sample once, also after it was deleted', async () => {
    const sample = reading('HK-1');
    const tombstone = sql`update app.vo2max_readings set deleted_at = now() where external_id = 'HK-1'`;
    expect(await run([sample])).toBe('ok');
    expect(await run([sample, sample])).toBe('23505');
    expect(await run([sample, tombstone, sample])).toBe('23505');
  });
});
