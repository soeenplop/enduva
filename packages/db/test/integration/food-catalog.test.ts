// Food catalog (task 3.1): the BLS dataset is readable in full by the API, narrowed to search tables
// (`bls_nutrients`, `bls_translations`) for the worker, and immutable for both. Only food_catalog_app writes it.
import { readFileSync } from 'node:fs';

import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { dataFile, parseBls, readSheet, toSql } from '../../scripts/import-bls.mjs';
import type { Database } from '../../src/index.js';
import { ACTORS, adminUrl, attempt, isBlocked, openDatabase, pgCode, rolledBack, USER_A, USER_B } from './support.js';

/** A test-only food: `Z` is no BLS main group, so it can't collide with imported data. */
const CODE = 'Z999001';

let admin: Database;
beforeAll(async () => {
  admin = openDatabase(adminUrl());
  await admin.execute(sql`delete from catalog.bls_foods where code = ${CODE}`);
  await admin.execute(sql`insert into catalog.bls_foods (code) values (${CODE})`);
  await admin.execute(
    sql`insert into catalog.bls_nutrients (bls_code, values, qualifiers)
        values (${CODE}, '{"ENERCC": 211, "PROT625": 7.2, "VITB12": 0}', '{"VITB12": "TR"}')`,
  );
  await admin.execute(
    sql`insert into catalog.bls_translations (bls_code, locale, name, aliases)
        values (${CODE}, 'de', 'Testbrot', '{}'), (${CODE}, 'en', 'Test bread', '{"Trial bread"}')`,
  );
  await admin.execute(sql`insert into catalog.bls_servings (bls_code, unit, grams) values (${CODE}, 'slice', 45)`);
});
afterAll(async () => {
  await admin.execute(sql`delete from catalog.bls_foods where code = ${CODE}`);
  await admin.$client.end();
});

describe('BLS dataset constraints', () => {
  /** The SQLSTATE a statement fails with, in its own rolled-back transaction. */
  const failure = (statement: SQL) =>
    rolledBack(
      (fn) => admin.transaction(fn),
      async (tx) => {
        try {
          await tx.execute(statement);
          return 'ok';
        } catch (error) {
          return pgCode(error);
        }
      },
    );

  it.each([
    ['a malformed code', sql`insert into catalog.bls_foods (code) values ('b101000')`],
    [
      'an unknown locale',
      sql`insert into catalog.bls_translations (bls_code, locale, name) values (${CODE}, 'fr', 'x')`,
    ],
    ['a blank name', sql`update catalog.bls_translations set name = ' ' where bls_code = ${CODE}`],
    [
      'an unknown serving unit',
      sql`insert into catalog.bls_servings (bls_code, unit, grams) values (${CODE}, 'bag', 5)`,
    ],
    ['a serving of 0 g', sql`update catalog.bls_servings set grams = 0 where bls_code = ${CODE}`],
    ['nutrients that are no object', sql`update catalog.bls_nutrients set values = '[]' where bls_code = ${CODE}`],
  ])('rejects %s', async (_, statement) => {
    expect(await failure(statement)).toBe('23514');
  });
});

describe('BLS dataset', () => {
  describe.each(ACTORS)('as $role', (actor) => {
    let db: Database;
    beforeAll(() => {
      db = openDatabase(actor.url());
    });
    afterAll(async () => {
      await db.$client.end();
    });

    if (actor.role === 'enduva_api') {
      it.each([USER_A, USER_B])('is readable in full by user %s', async (user) => {
        const row = await actor.open(
          db,
          user,
        )(async (tx) => {
          const { rows } = await tx.execute<{ names: string[]; kcal: number; qualifiers: unknown; grams: string }>(
            sql`select array(select t.name from catalog.bls_translations t where t.bls_code = f.code order by t.locale) as names,
                       (n.values->>'ENERCC')::float8 as kcal, n.qualifiers, s.grams::text as grams
                from catalog.bls_foods f
                join catalog.bls_nutrients n on n.bls_code = f.code
                join catalog.bls_servings s on s.bls_code = f.code
                where f.code = ${CODE}`,
          );
          return rows[0];
        });
        expect(row).toEqual({
          names: ['Testbrot', 'Test bread'],
          kcal: 211,
          qualifiers: { VITB12: 'TR' },
          grams: '45.00',
        });
      });
    } else {
      it.each([USER_A, USER_B])('reads only search tables (nutrients and translations) for user %s', async (user) => {
        const row = await actor.open(
          db,
          user,
        )(async (tx) => {
          const { rows } = await tx.execute<{ names: string[]; kcal: number; qualifiers: unknown }>(
            sql`select array(select t.name from catalog.bls_translations t where t.bls_code = n.bls_code order by t.locale) as names,
                       (n.values->>'ENERCC')::float8 as kcal, n.qualifiers
                from catalog.bls_nutrients n
                where n.bls_code = ${CODE}`,
          );
          return rows[0];
        });
        expect(row).toEqual({
          names: ['Testbrot', 'Test bread'],
          kcal: 211,
          qualifiers: { VITB12: 'TR' },
        });
      });

      it.each([
        ['bls_foods', sql`select 1 from catalog.bls_foods where code = ${CODE}`],
        ['bls_servings', sql`select 1 from catalog.bls_servings where bls_code = ${CODE}`],
      ])('cannot read %s', async (_, statement) => {
        expect(
          await attempt(() =>
            rolledBack(
              (fn) => actor.open(db, USER_A)(fn),
              async (tx) => (await tx.execute(statement)).rowCount ?? 0,
            ),
          ),
        ).toEqual({ denied: true });
      });
    }

    /** Runs one statement as A in its own rolled-back transaction: rows touched, or denied. */
    const tryAsA = (statement: SQL) =>
      rolledBack(
        (fn) => actor.open(db, USER_A)(fn),
        async (tx) => attempt(async () => (await tx.execute(statement)).rowCount ?? 0),
      );

    it.each([
      ['add a food', sql`insert into catalog.bls_foods (code) values ('Z999002')`],
      ['change a food', sql`update catalog.bls_foods set note = 'x' where code = ${CODE}`],
      ['delete a food', sql`delete from catalog.bls_foods where code = ${CODE}`],
      ['change nutrients', sql`update catalog.bls_nutrients set values = '{}' where bls_code = ${CODE}`],
      ['delete nutrients', sql`delete from catalog.bls_nutrients where bls_code = ${CODE}`],
      ['rename a food', sql`update catalog.bls_translations set name = 'x' where bls_code = ${CODE}`],
      ['delete names', sql`delete from catalog.bls_translations where bls_code = ${CODE}`],
      ['add a serving', sql`insert into catalog.bls_servings (bls_code, unit, grams) values (${CODE}, 'piece', 50)`],
      ['change a serving', sql`update catalog.bls_servings set grams = 1 where bls_code = ${CODE}`],
      ['delete a serving', sql`delete from catalog.bls_servings where bls_code = ${CODE}`],
    ])('cannot %s', async (_, statement) => {
      expect(isBlocked(await tryAsA(statement))).toBe(true);
    });
  });
});

describe('BLS importer', () => {
  const fixture = parseBls(
    readSheet(dataFile(readFileSync(new URL('../fixtures/bls/BLS_4_0_fixture.xlsx', import.meta.url)))),
  );
  const servings = JSON.parse(readFileSync(new URL('../../seed/bls/servings.json', import.meta.url), 'utf8')) as Record<
    string,
    Record<string, number>
  >;

  it('is idempotent, and the local seed holds the fixture', async () => {
    const counts = await rolledBack(
      (fn) => admin.transaction(fn),
      async (tx) => {
        const count = async () =>
          (
            await tx.execute<{ foods: number; names: number; servings: number; bread: string | null }>(
              sql`select (select count(*)::int from catalog.bls_foods where code <> ${CODE}) as foods,
                         (select count(*)::int from catalog.bls_translations where bls_code <> ${CODE}) as names,
                         (select count(*)::int from catalog.bls_servings where bls_code <> ${CODE}) as servings,
                         (select name from catalog.bls_translations where bls_code = 'B101000' and locale = 'de') as bread`,
            )
          ).rows[0];
        const seeded = await count();
        await tx.execute(sql.raw(toSql(fixture, { servings })));
        const once = await count();
        await tx.execute(sql.raw(toSql(fixture, { servings })));
        return { seeded, once, twice: await count() };
      },
    );
    const expected = { foods: 14, names: 28, servings: 13, bread: 'Vollkornbrot' };
    expect(counts).toEqual({ seeded: expected, once: expected, twice: expected });
  });

  it('prunes foods a complete release no longer contains', async () => {
    const left = await rolledBack(
      (fn) => admin.transaction(fn),
      async (tx) => {
        await tx.execute(sql.raw(toSql(fixture.slice(0, 2), { servings, prune: true })));
        return (await tx.execute<{ n: number }>(sql`select count(*)::int as n from catalog.bls_foods`)).rows[0]?.n;
      },
    );
    expect(left).toBe(2);
  });
});
