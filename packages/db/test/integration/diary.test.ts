// Nutrition diary (task 3.3): the checks that tie an entry's food reference, amount and serving together, the single
// live favourite per food, and that another user's custom food is invisible even by its id. The cross-tenant matrix
// and the synced-table checklist cover the tables themselves (cross-tenant.test.ts, sync.test.ts).
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { withUserTx, type Database } from '../../src/index.js';
import { apiUrl, claimsFor, openDatabase, pgCode, rolledBack, USER_A } from './support.js';

/** B's seeded custom food (supabase/seed.sql). */
const B_CUSTOM_FOOD = '0000000b-0000-4000-8000-0000000000bd';

const entry = (columns: SQL, values: SQL) =>
  sql`insert into app.diary_entries (id, user_id, date, meal, nutrients, source, ${columns})
      values (gen_random_uuid(), ${USER_A}, '2026-11-03', 'lunch', '{}', 'manual', ${values})`;

describe('diary tables', () => {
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
    ['a quick-add without a food', entry(sql`name`, sql`null`), 'ok'],
    [
      'a food with name and amount',
      entry(sql`food_source, food_ref, name, amount, amount_unit`, sql`'bls', 'B100000', 'Brot', 80, 'g'`),
      'ok',
    ],
    [
      'a food source without a ref',
      entry(sql`food_source, name, amount, amount_unit`, sql`'bls', 'Brot', 80, 'g'`),
      '23514',
    ],
    ['a food without an amount', entry(sql`food_source, food_ref, name`, sql`'off', '4000000000000', 'Brot'`), '23514'],
    ['an amount without a unit', entry(sql`amount`, sql`80`), '23514'],
    ['a serving count without a unit', entry(sql`serving_count`, sql`2`), '23514'],
    [
      'an unknown food source',
      entry(sql`food_source, food_ref, name, amount, amount_unit`, sql`'usda', '1', 'x', 1, 'g'`),
      '23514',
    ],
  ])('checks %s', async (_, statement, expected) => {
    expect(await run([statement])).toBe(expected);
  });

  it('keeps one live favourite per food, and a tombstone does not count', async () => {
    const favourite = sql`insert into app.favourite_foods (id, user_id, food_source, food_ref, name)
        values (gen_random_uuid(), ${USER_A}, 'bls', 'B200000', 'Milch')`;
    const unfavourite = sql`update app.favourite_foods set deleted_at = now() where food_ref = 'B200000'`;
    expect(await run([favourite, unfavourite, favourite])).toBe('ok');
    expect(await run([favourite, favourite])).toBe('23505');
  });

  it("can't read another user's custom food by its id", async () => {
    const rows = await rolledBack(
      (fn) => withUserTx(api, claimsFor(USER_A), fn),
      async (tx) => (await tx.execute(sql`select 1 from app.custom_foods where id = ${B_CUSTOM_FOOD}`)).rowCount,
    );
    expect(rows).toBe(0);
  });
});
