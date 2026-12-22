import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { afterAll, expect, it } from 'vitest';

import { withWorkerScanTx } from '../../src/index.js';
import { adminUrl, openDatabase, rolledBack, USER_A, USER_B, workerUrl } from './support.js';

const admin = openDatabase(adminUrl());
const worker = openDatabase(workerUrl());
afterAll(async () => {
  await Promise.all([admin.$client.end(), worker.$client.end()]);
});

const sweep = sql`select app.purge_expired_plan_drafts() as removed`;
const insert = sql`insert into app.training_plans
  (id, user_id, name, focus, source, start_date, end_date, ai_prompt, ai_model, status, created_at)`;

it('expires only stale drafts across users in bounded batches, cascading sessions and adaptations', async () => {
  await rolledBack(
    (fn) => admin.transaction(fn),
    async (tx) => {
      const boundary = randomUUID();
      await tx.execute(sql`${insert}
      select gen_random_uuid(), ${USER_A}::uuid, 'Old', 'endurance', 'ai', current_date, current_date, 'p', 'm',
             'draft', now() - interval '8 days' from generate_series(1, 100)`);
      await tx.execute(sql`${insert}
      select id, ${USER_B}::uuid, 'Sweep fixture', 'endurance', 'ai', current_date, current_date, 'p', 'm', status, created
      from (values
        (${boundary}::uuid, 'draft', now() - interval '7 days'),
        (gen_random_uuid(), 'draft', now() - interval '7 days' + interval '1 second'),
        (gen_random_uuid(), 'active', now() - interval '9 days'),
        (gen_random_uuid(), 'completed', now() - interval '9 days'),
        (gen_random_uuid(), 'archived', now() - interval '9 days')
      ) as plans(id, status, created)`);
      await tx.execute(sql`insert into app.planned_sessions (user_id, plan_id, date, kind)
                          values (${USER_B}, ${boundary}, current_date, 'rest')`);
      await tx.execute(sql`insert into app.plan_adaptations (user_id, plan_id, week_start, trigger)
                          values (${USER_B}, ${boundary}, current_date, 'manual')`);
      await tx.execute(sql`set local role enduva_worker`);
      expect((await tx.execute(sweep)).rows).toEqual([{ removed: 100 }]);
      await tx.execute(sql`reset role`);
      expect((await tx.execute(sql`select from app.training_plans where id = ${boundary}`)).rowCount).toBe(1);
      await tx.execute(sql`set local role enduva_worker`);
      expect((await tx.execute(sweep)).rows).toEqual([{ removed: 1 }]);
      expect((await tx.execute(sweep)).rows).toEqual([{ removed: 0 }]);
      await tx.execute(sql`reset role`);
      expect((await tx.execute(sql`select from app.planned_sessions where plan_id = ${boundary}`)).rowCount).toBe(0);
      expect((await tx.execute(sql`select from app.plan_adaptations where plan_id = ${boundary}`)).rowCount).toBe(0);
      expect(
        (await tx.execute(sql`select status from app.training_plans where name = 'Sweep fixture' order by status`))
          .rows,
      ).toEqual(['active', 'archived', 'completed', 'draft'].map((status) => ({ status })));
    },
  );
});

it('skips an acceptance in flight and preserves the accepted plan on the next run', async () => {
  const id = randomUUID();
  await admin.execute(sql`${insert} values
    (${id}, ${USER_A}, 'Accept', 'endurance', 'ai', current_date, current_date, 'p', 'm', 'draft', now() - interval '8 days')`);
  const run = () =>
    rolledBack(
      (fn) => withWorkerScanTx(worker, fn),
      async (tx) => {
        await tx.execute(sql`set local lock_timeout = '1s'`);
        return (await tx.execute(sweep)).rows;
      },
    );
  try {
    await admin.transaction(async (tx) => {
      await tx.execute(sql`update app.training_plans set status = 'active' where id = ${id}`);
      expect(await run()).toEqual([{ removed: 0 }]);
    });
    expect(await run()).toEqual([{ removed: 0 }]);
  } finally {
    await admin.execute(sql`delete from app.training_plans where id = ${id}`);
  }
});
