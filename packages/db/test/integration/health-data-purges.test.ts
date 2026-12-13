// The health-data purge (supabase/migrations/…_health_data_purge_security.sql, issue #212): the worker purges only
// through app.purge_health_data(), only its transaction user's rows, and only after a withdrawal of at least 30 days
// without a grant; it finds due users through app.due_health_data_purges(); the purge marker is the worker's to read
// and complete only. The consents a case needs are committed by the migration role and restored afterwards; every
// purge runs in a rolled-back worker transaction, so the seeded health data stays.
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type Database, type Transaction, withUserTx, withWorkerScanTx, withWorkerTx } from '../../src/index.js';
import {
  adminUrl,
  apiUrl,
  attempt,
  claimsFor,
  openDatabase,
  pgCode,
  rolledBack,
  USER_A,
  USER_B,
  workerUrl,
} from './support.js';

describe('health-data purge', () => {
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

  /**
   * Runs `fn` while each listed user's `health_data` consent is one granted 90 days ago and, unless `null`, withdrawn
   * that many days ago (committed); then restores the seeded consents exactly.
   */
  async function withConsents<T>(setup: Readonly<Record<string, number | null>>, fn: () => Promise<T>): Promise<T> {
    const users = Object.keys(setup);
    const { rows: seeded } = await admin.execute<{
      id: string;
      user_id: string;
      consent_version: string;
      granted_at: string;
      granted_source: string | null;
    }>(
      sql`select id, user_id, consent_version, granted_at::text, granted_source from app.consents
          where purpose = 'health_data' and revoked_at is null
            and user_id in (${sql.join(
              users.map((u) => sql`${u}::uuid`),
              sql`, `,
            )})`,
    );
    await admin.transaction(async (tx) => {
      await tx.execute(
        sql`delete from app.consents where purpose = 'health_data'
            and user_id in (${sql.join(
              users.map((u) => sql`${u}::uuid`),
              sql`, `,
            )})`,
      );
      for (const [userId, days] of Object.entries(setup)) {
        await tx.execute(sql`select set_config('app.granted_at', (now() - interval '90 days')::text, true)`);
        await tx.execute(
          sql`insert into app.consents (user_id, purpose, consent_version, granted_source)
              values (${userId}, 'health_data', '2026-11', 'web')`,
        );
        if (days === null) continue;
        await tx.execute(
          sql`select set_config('app.revoked_at', (now() - make_interval(days => ${days}))::text, true)`,
        );
        await tx.execute(
          sql`update app.consents set revoked_at = now() where user_id = ${userId} and purpose = 'health_data'`,
        );
      }
    });
    try {
      return await fn();
    } finally {
      await admin.transaction(async (tx) => {
        await tx.execute(
          sql`delete from app.consents where purpose = 'health_data'
              and user_id in (${sql.join(
                users.map((u) => sql`${u}::uuid`),
                sql`, `,
              )})`,
        );
        for (const row of seeded) {
          await tx.execute(sql`select set_config('app.granted_at', ${row.granted_at}, true)`);
          await tx.execute(
            sql`insert into app.consents (id, user_id, purpose, consent_version, granted_source)
                values (${row.id}, ${row.user_id}, 'health_data', ${row.consent_version}, ${row.granted_source})`,
          );
        }
      });
    }
  }

  const asWorker = <T>(userId: string, fn: (tx: Transaction) => Promise<T>) =>
    rolledBack((run) => withWorkerTx(worker, userId, run), fn);

  const due = () =>
    withWorkerScanTx(worker, async (tx) =>
      (await tx.execute<{ user_id: string }>(sql`select app.due_health_data_purges(1000) as user_id`)).rows.map(
        (row) => row.user_id,
      ),
    );

  const purge = async (tx: Transaction, at = sql`now()`) =>
    (await tx.execute<{ purged: boolean }>(sql`select app.purge_health_data(${at}) as purged`)).rows[0]!.purged;

  const healthRows = async (tx: Transaction, userId: string) =>
    (
      await tx.execute<{ goals: number; medication: number; energy: number }>(
        sql`select (select count(*)::int from app.nutrition_goals where user_id = ${userId}) as goals,
                   (select count(*)::int from app.medication_periods where user_id = ${userId}) as medication,
                   (select count(*)::int from app.daily_active_energy where user_id = ${userId}) as energy`,
      )
    ).rows[0];

  it('purges only its own user after 30 days withdrawn, records the purge, and lists the user as due until then', async () => {
    await withConsents({ [USER_A]: 40, [USER_B]: 40 }, async () => {
      expect(await due()).toEqual(expect.arrayContaining([USER_A, USER_B]));
      const result = await asWorker(USER_A, async (tx) => {
        const purged = await purge(tx);
        const marker = (
          await tx.execute<{ pending: boolean }>(
            sql`select objects_removed_at is null as pending from app.health_data_purges`,
          )
        ).rows;
        const completed = (await tx.execute(sql`update app.health_data_purges set objects_removed_at = now()`))
          .rowCount;
        return { purged, marker, completed, a: await healthRows(tx, USER_A) };
      });
      expect(result).toEqual({
        purged: true,
        marker: [{ pending: true }],
        completed: 1,
        a: { goals: 0, medication: 0, energy: 0 },
      });
      // The worker acting for A sees none of B's rows, so B's are checked as B: untouched.
      expect(await asWorker(USER_B, (tx) => healthRows(tx, USER_B))).toEqual({ goals: 1, medication: 1, energy: 1 });
    });
  });

  it.each([
    ['withdrawn 29 days ago', 29],
    ['still granted', null],
  ])('refuses while the consent is %s', async (_, days) => {
    await withConsents({ [USER_A]: days }, async () => {
      expect(await due()).not.toContain(USER_A);
      expect(
        await asWorker(USER_A, async (tx) => ({ purged: await purge(tx), rows: await healthRows(tx, USER_A) })),
      ).toEqual({ purged: false, rows: { goals: 1, medication: 1, energy: 1 } });
    });
  });

  it('refuses a cutoff in the future or one when a grant was active, and a call without a user', async () => {
    await withConsents({ [USER_A]: 40 }, async () => {
      expect(await asWorker(USER_A, (tx) => purge(tx, sql`now() + interval '1 day'`))).toBe(false);
      // 50 days ago the grant (from 90 days ago, withdrawn 40 days ago) was still active.
      expect(await asWorker(USER_A, (tx) => purge(tx, sql`now() - interval '50 days'`))).toBe(false);
    });
    const failure = await withWorkerScanTx(worker, (tx) => purge(tx)).then(
      () => 'none',
      (error: unknown) => pgCode(error),
    );
    expect(failure).toBe('42501');
  });

  it('gives the worker no other write on the marker, and the API no access at all', async () => {
    expect(
      await attempt(() =>
        asWorker(
          USER_A,
          async (tx) =>
            (
              await tx.execute(
                sql`insert into app.health_data_purges (user_id, purged_before) values (${USER_A}, now())`,
              )
            ).rowCount ?? 0,
        ),
      ),
    ).toEqual({ denied: true });
    expect(
      await attempt(() =>
        asWorker(
          USER_A,
          async (tx) => (await tx.execute(sql`update app.health_data_purges set purged_before = now()`)).rowCount ?? 0,
        ),
      ),
    ).toEqual({ denied: true });
    for (const statement of [
      sql`select from app.health_data_purges`,
      sql`select app.purge_health_data(now())`,
      sql`select app.due_health_data_purges(1)`,
      sql`select app.replay_health_data_purge(now())`,
    ])
      expect(
        await attempt(() =>
          rolledBack(
            (run) => withUserTx(api, claimsFor(USER_A), run),
            async (tx) => (await tx.execute(statement)).rowCount ?? 0,
          ),
        ),
      ).toEqual({ denied: true });
  });

  it('lets the replay apply a logged purge without consent proof, once, never with a future cutoff', async () => {
    // The seeded consent is still granted: the logged event alone is the proof.
    const result = await asWorker(USER_A, async (tx) => {
      const replay = async () =>
        (await tx.execute<{ changed: boolean }>(sql`select app.replay_health_data_purge(now()) as changed`)).rows[0]!
          .changed;
      const first = await replay();
      const feed = (await tx.execute(sql`select last_seq, purged_seq from app.sync_state`)).rows;
      const second = await replay();
      return {
        first,
        second,
        rows: await healthRows(tx, USER_A),
        feedUnchanged:
          JSON.stringify(feed) ===
          JSON.stringify((await tx.execute(sql`select last_seq, purged_seq from app.sync_state`)).rows),
      };
    });
    expect(result).toEqual({
      first: true,
      second: false,
      rows: { goals: 0, medication: 0, energy: 0 },
      feedUnchanged: true,
    });
    const failure = await asWorker(USER_A, (tx) =>
      tx.execute(sql`select app.replay_health_data_purge(now() + interval '1 day')`),
    ).then(
      () => 'none',
      (error: unknown) => pgCode(error),
    );
    expect(failure).toBe('22023');
  });

  it('stamps when the height was written, and only the database may', async () => {
    const result = await asWorker(USER_A, async (tx) => {
      const stamp = async () =>
        (await tx.execute<{ at: string | null }>(sql`select height_updated_at::text as at from app.profiles`)).rows[0]!
          .at;
      await tx.execute(sql`update app.profiles set height_cm = 177`);
      const written = await stamp();
      await tx.execute(sql`update app.profiles set display_name = 'Renamed'`);
      return { written, kept: (await stamp()) === written };
    });
    expect(result.written).not.toBeNull();
    expect(result.kept).toBe(true);
    expect(
      await attempt(() =>
        asWorker(
          USER_A,
          async (tx) => (await tx.execute(sql`update app.profiles set height_updated_at = now()`)).rowCount ?? 0,
        ),
      ),
    ).toEqual({ denied: true });
  });
});
