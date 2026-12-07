// Body metrics (task 3.3b): the value range per kind, the HealthKit sample id that a HealthKit value needs and a manual
// one must not have, and that a sample is stored once, tombstones included. The cross-tenant matrix and the
// synced-table checklist cover the table itself (cross-tenant.test.ts, sync.test.ts).
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { withUserTx, type Database } from '../../src/index.js';
import { apiUrl, claimsFor, openDatabase, pgCode, rolledBack, USER_A } from './support.js';

const metric = (kind: string, value: number, source = 'manual', externalId: string | null = null) =>
  sql`insert into app.body_metrics (id, user_id, kind, value, measured_at, time_zone, source, external_id)
      values (gen_random_uuid(), ${USER_A}, ${kind}, ${value}, now(), 'Europe/Berlin', ${source}, ${externalId})`;

describe('body metrics table', () => {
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

  it.each([
    ['a weight', metric('weight', 72.5), 'ok'],
    ['a body fat percentage', metric('body_fat', 18), 'ok'],
    ['a waist measurement', metric('waist', 82), 'ok'],
    ['a HealthKit weight with its sample id', metric('weight', 72.5, 'healthkit', 'HK-1'), 'ok'],
    ['a weight out of range', metric('weight', 5), '23514'],
    ['a body fat percentage out of range', metric('body_fat', 90), '23514'],
    ['an unknown kind', metric('shoe_size', 44), '23514'],
    ['a HealthKit value without a sample id', metric('weight', 72.5, 'healthkit'), '23514'],
    ['a manual value with a sample id', metric('weight', 72.5, 'manual', 'HK-1'), '23514'],
  ])('checks %s', async (_, statement, expected) => {
    expect(await run([statement])).toBe(expected);
  });

  it('stores a HealthKit sample once, also after it was deleted', async () => {
    const sample = metric('weight', 72.5, 'healthkit', 'HK-2');
    const tombstone = sql`update app.body_metrics set deleted_at = now() where external_id = 'HK-2'`;
    expect(await run([sample, sample])).toBe('23505');
    expect(await run([sample, tombstone, sample])).toBe('23505');
  });
});
