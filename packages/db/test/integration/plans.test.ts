// Training plans (tasks 4.1 and 4.2, ADR-0009): the worker only links and unlinks completions (its restrictive
// policy), the checks keep a session's kind, status and link consistent and the generation metadata to generated
// plans. The cross-tenant matrix covers the tables themselves.
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type Database, withUserTx, withWorkerTx } from '../../src/index.js';
import { apiUrl, claimsFor, openDatabase, pgCode, rolledBack, USER_A, workerUrl } from './support.js';

/** User A's seeded run on 2026-11-03 (supabase/seed.sql). */
const SESSION = '0000000a-0000-4000-8000-0000000000d2';
const ACTIVITY = '0000000a-0000-4000-8000-0000000000a5';
const update = (set: SQL) => sql`update app.planned_sessions set ${set} where id = ${SESSION}`;
const link = update(sql`status = 'done', completed_activity_id = ${ACTIVITY}, completion_source = 'auto'`);
const unlink = update(sql`status = 'planned', completed_activity_id = null, completion_source = null`);

describe('planned sessions table', () => {
  let api: Database;
  let worker: Database;
  beforeAll(() => {
    api = openDatabase(apiUrl('pooler'));
    worker = openDatabase(workerUrl('pooler'));
  });
  afterAll(async () => {
    await Promise.all([api.$client.end(), worker.$client.end()]);
  });

  const run = (role: 'api' | 'worker', statements: readonly SQL[]) =>
    rolledBack(
      (fn) => (role === 'api' ? withUserTx(api, claimsFor(USER_A), fn) : withWorkerTx(worker, USER_A, fn)),
      async (tx) => {
        try {
          for (const statement of statements) {
            const { rowCount } = await tx.execute(statement);
            if (rowCount === 0) return 'no rows';
          }
          return 'ok';
        } catch (error) {
          return pgCode(error);
        }
      },
    );

  it('lets the worker link and unlink, nothing else', async () => {
    expect(await run('worker', [link])).toBe('ok');
    expect(await run('worker', [link, unlink])).toBe('ok');
    expect(await run('worker', [update(sql`status = 'skipped'`)])).toBe('42501');
    expect(await run('worker', [update(sql`status = 'done'`)])).toBe('42501');
    expect(await run('worker', [update(sql`title = 'Easy'`)])).toBe('42501');
  });

  it('lets the API skip or mark a session done without a link', async () => {
    expect(await run('api', [update(sql`status = 'skipped'`)])).toBe('ok');
    expect(await run('api', [update(sql`status = 'done'`)])).toBe('ok');
    expect(await run('api', [link])).toBe('ok');
  });

  it.each([
    ['a link without done', update(sql`completed_activity_id = ${ACTIVITY}, completion_source = 'auto'`)],
    ['a link without its source', update(sql`status = 'done', completed_activity_id = ${ACTIVITY}`)],
    [
      'a workout completing an endurance session',
      update(sql`status = 'done', completed_workout_id = ${ACTIVITY}, completion_source = 'manual'`),
    ],
    ['moved without its first day', update(sql`status = 'moved'`)],
    ['an endurance session without a sport', update(sql`sport = null`)],
  ])('refuses %s', async (_, statement) => {
    expect(await run('api', [statement])).toBe('23514');
  });
});

describe('training plans table', () => {
  let api: Database;
  beforeAll(() => {
    api = openDatabase(apiUrl('pooler'));
  });
  afterAll(async () => {
    await api.$client.end();
  });

  const insert = (source: string, prompt: string | null, model: string | null) =>
    rolledBack(
      (fn) => withUserTx(api, claimsFor(USER_A), fn),
      async (tx) => {
        try {
          await tx.execute(
            sql`insert into app.training_plans (user_id, name, focus, source, start_date, end_date, ai_prompt, ai_model)
                values (app.current_user_id(), 'Plan', 'endurance', ${source}, '2027-01-04', '2027-01-31', ${prompt},
                        ${model})`,
          );
          return 'ok';
        } catch (error) {
          return pgCode(error);
        }
      },
    );

  it('keeps the generation metadata to generated plans, and requires it there', async () => {
    expect(await insert('ai', 'plan-generation@1', 'model')).toBe('ok');
    expect(await insert('manual', null, null)).toBe('ok');
    expect(await insert('ai', null, null)).toBe('23514');
    expect(await insert('ai', 'plan-generation@1', null)).toBe('23514');
    expect(await insert('ai', null, 'model')).toBe('23514');
    expect(await insert('manual', 'plan-generation@1', 'model')).toBe('23514');
    expect(await insert('manual', 'plan-generation@1', null)).toBe('23514');
    expect(await insert('manual', null, 'model')).toBe('23514');
    expect(await insert('ai', 'p'.repeat(201), 'model')).toBe('23514');
  });
});
