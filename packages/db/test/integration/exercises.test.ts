// Exercise library (task 2.1): the seeded library is readable by every user in de and en and immutable for the
// runtime roles; custom exercises and their translations are their owner's alone (cross-tenant).
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Database } from '../../src/index.js';
import { ACTORS, attempt, isBlocked, openDatabase, rolledBack, ROUTES, USER_A, USER_B } from './support.js';

/** The seeded custom exercise of each user (supabase/seed.sql). */
const CUSTOM: Readonly<Record<string, string>> = {
  [USER_A]: '0000000a-0000-4000-8000-0000000000a7',
  [USER_B]: '0000000b-0000-4000-8000-0000000000b7',
};

describe.each(ROUTES)('exercise library via %s', (route) => {
  describe.each(ACTORS)('as $role', (actor) => {
    let db: Database;
    beforeAll(() => {
      db = openDatabase(actor.url(route));
    });
    afterAll(async () => {
      await db.$client.end();
    });

    it('reads the seeded library, searchable in de and en', async () => {
      const rows = await actor.open(
        db,
        USER_A,
      )(async (tx) => {
        const count = async (statement: SQL) => Number((await tx.execute<{ n: string }>(statement)).rows[0]?.n);
        return {
          global: await count(sql`select count(*) as n from app.exercises where owner_user_id is null`),
          de: await count(
            sql`select count(*) as n from app.exercise_translations where locale = 'de' and name ilike '%kniebeuge%'`,
          ),
          en: await count(
            sql`select count(*) as n from app.exercise_translations where locale = 'en' and name ilike '%squat%'`,
          ),
        };
      });
      expect(rows.global).toBeGreaterThanOrEqual(800);
      expect(rows.de).toBeGreaterThan(10);
      expect(rows.en).toBeGreaterThan(10);
    });

    it('sees its own custom exercise and not the other user’s', async () => {
      const visible = await actor.open(
        db,
        USER_A,
      )(async (tx) => ({
        exercises: (
          await tx.execute<{ id: string }>(sql`select id from app.exercises where owner_user_id is not null`)
        ).rows.map((row) => row.id),
        translations: (
          await tx.execute<{ id: string }>(
            sql`select exercise_id as id from app.exercise_translations where exercise_id in (${CUSTOM[USER_A]}, ${CUSTOM[USER_B]})`,
          )
        ).rows.map((row) => row.id),
      }));
      expect(visible).toEqual({ exercises: [CUSTOM[USER_A]], translations: [CUSTOM[USER_A]] });
    });

    /** Runs one statement as A in its own rolled-back transaction: rows touched, or denied. */
    const tryAsA = (statement: SQL) =>
      rolledBack(
        (fn) => actor.open(db, USER_A)(fn),
        async (tx) => attempt(async () => (await tx.execute(statement)).rowCount ?? 0),
      );

    it.each([
      ['update exercises', sql`update app.exercises set type = type where owner_user_id is null`],
      ['delete exercises', sql`delete from app.exercises where owner_user_id is null`],
      ['update translations', sql`update app.exercise_translations set name = name where locale = 'en'`],
      ['delete translations', sql`delete from app.exercise_translations where locale = 'en'`],
      [
        'add a translation',
        sql`insert into app.exercise_translations (exercise_id, locale, name)
            select id, 'de', 'x' from app.exercises where slug = 'barbell-squat'`,
      ],
    ])('cannot %s of the global library', async (_, statement) => {
      expect(isBlocked(await tryAsA(statement))).toBe(true);
    });

    const other = CUSTOM[USER_B] ?? '';
    it.each([
      ['read it', sql`select 1 from app.exercises where id = ${other}`],
      ['update it', sql`update app.exercises set type = type where id = ${other}`],
      ['delete it', sql`delete from app.exercises where id = ${other}`],
      ['read its names', sql`select 1 from app.exercise_translations where exercise_id = ${other}`],
      ['rename it', sql`update app.exercise_translations set name = 'x' where exercise_id = ${other}`],
      ['delete its names', sql`delete from app.exercise_translations where exercise_id = ${other}`],
      ['name it', sql`insert into app.exercise_translations (exercise_id, locale, name) values (${other}, 'de', 'x')`],
      [
        'create one for B',
        sql`insert into app.exercises (owner_user_id, type, equipment) values (${USER_B}, 'weight_reps', 'none')`,
      ],
    ])('cannot %s: another user’s custom exercise', async (_, statement) => {
      expect(isBlocked(await tryAsA(statement))).toBe(true);
    });

    it.runIf(actor.role === 'enduva_api')('creates, renames and deletes its own custom exercise', async () => {
      const result = await rolledBack(
        (fn) => actor.open(db, USER_A)(fn),
        async (tx) => {
          const { rows } = await tx.execute<{ id: string; source: string }>(
            sql`insert into app.exercises (owner_user_id, type, equipment, primary_muscles)
                values (${USER_A}, 'bodyweight_reps', 'none', '{chest}') returning id, source`,
          );
          const id = rows[0]?.id ?? '';
          await tx.execute(
            sql`insert into app.exercise_translations (exercise_id, locale, name) values (${id}, 'de', 'Neue Übung')`,
          );
          const renamed = await tx.execute(
            sql`update app.exercise_translations set name = 'Umbenannt' where exercise_id = ${id}`,
          );
          const deleted = await tx.execute(sql`delete from app.exercises where id = ${id}`);
          const left = await tx.execute(sql`select 1 from app.exercise_translations where exercise_id = ${id}`);
          return { source: rows[0]?.source, renamed: renamed.rowCount, deleted: deleted.rowCount, left: left.rowCount };
        },
      );
      expect(result).toEqual({ source: 'custom', renamed: 1, deleted: 1, left: 0 });
    });
  });
});
