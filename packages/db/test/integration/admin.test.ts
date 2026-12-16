// Admin area (db/migrations/…_admin_area.sql, task 5.3, ADR-0012): the admin functions refuse every caller whose profile
// isn't `role = 'admin'`, write their audit entry with the change, and only admins read the audit log.
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Database, Transaction } from '../../src/index.js';
import { adminUrl, claimsFor, openDatabase, pgCode, rolledBack, USER_A, USER_B } from './support.js';

/** A transaction as the superuser that makes `admin` an admin, then acts as enduva_api for `actor`; rolled back. */
function asApi(db: Database, actor: string, { admin }: { admin?: string } = {}) {
  return <T>(fn: (tx: Transaction) => Promise<T>) =>
    rolledBack(
      (run) => db.transaction(run),
      async (tx) => {
        if (admin !== undefined) await tx.execute(sql`update app.profiles set role = 'admin' where user_id = ${admin}`);
        await tx.execute(
          sql`select set_config('request.jwt.claims', ${JSON.stringify(claimsFor(actor))}, true),
                     set_config('role', 'enduva_api', true)`,
        );
        return fn(tx);
      },
    );
}

const code = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => pgCode(error),
  );

const calls = {
  users: (tx: Transaction) => tx.execute(sql`select * from app.admin_users(null, 50, 0)`),
  quota: (tx: Transaction) => tx.execute(sql`select app.admin_set_ai_quota(${USER_B}::uuid, 50)`),
  entitlement: (tx: Transaction) => tx.execute(sql`select app.admin_set_entitlement(${USER_B}::uuid, 'premium', null)`),
  flag: (tx: Transaction) => tx.execute(sql`select app.admin_set_feature_flag('ai_kill_switch', true)`),
};

describe('admin functions', () => {
  let db: Database;
  beforeAll(() => {
    db = openDatabase(adminUrl());
  });
  afterAll(async () => {
    await db.$client.end();
  });

  it.each(Object.entries(calls))('refuse a user who is not an admin: %s', async (_name, call) => {
    expect(await asApi(db, USER_A)((tx) => code(call(tx)))).toBe('42501');
    // Another user being an admin doesn't make the caller one.
    expect(await asApi(db, USER_A, { admin: USER_B })((tx) => code(call(tx)))).toBe('42501');
  });

  it('list users without health data, with consents, usage, quota and entitlement', async () => {
    const rows = await asApi(db, USER_A, { admin: USER_A })(async (tx) => {
      await tx.execute(sql`select app.admin_set_ai_quota(${USER_B}::uuid, 50)`);
      await tx.execute(sql`select app.admin_set_entitlement(${USER_B}::uuid, 'premium', null)`);
      return (await tx.execute<Record<string, unknown>>(sql`select * from app.admin_users(${USER_B}, 50, 0)`)).rows;
    });
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(Object.keys(row).sort()).toEqual(
      [
        'ai_calls_24h',
        'ai_calls_30d',
        'ai_quota_override',
        'ai_tokens_30d',
        'consents',
        'created_at',
        'deletion_requested',
        'last_active_at',
        'locale',
        'manual_tier',
        'manual_valid_until',
        'role',
        'suspended',
        'tier',
        'total',
        'user_id',
      ].sort(),
    );
    expect(row).toMatchObject({ user_id: USER_B, ai_quota_override: 50, tier: 'premium', manual_tier: 'premium' });
  });

  it('write an audit entry with each change, in the same transaction', async () => {
    const entries = await asApi(db, USER_A, { admin: USER_A })(async (tx) => {
      await tx.execute(sql`select app.admin_set_ai_quota(${USER_B}::uuid, 50)`);
      await tx.execute(sql`select app.admin_set_ai_quota(${USER_B}::uuid, null)`);
      await tx.execute(sql`select app.admin_set_entitlement(${USER_B}::uuid, 'free', '2027-01-01T00:00:00Z')`);
      await tx.execute(sql`select app.admin_set_feature_flag('ai_kill_switch', true)`);
      const flag = await tx.execute(sql`select enabled from app.feature_flags where key = 'ai_kill_switch'`);
      const log = await tx.execute<{
        actor_id: string;
        action: string;
        target_user_id: string | null;
        details: unknown;
      }>(sql`select actor_id, action, target_user_id, details from app.admin_audit_log order by created_at, action`);
      return { flag: flag.rows, log: log.rows };
    });
    expect(entries.flag).toEqual([{ enabled: true }]);
    expect(entries.log).toEqual([
      {
        actor_id: USER_A,
        action: 'ai_quota_cleared',
        target_user_id: USER_B,
        details: { dailyQuota: null, previous: 50 },
      },
      { actor_id: USER_A, action: 'ai_quota_set', target_user_id: USER_B, details: { dailyQuota: 50, previous: null } },
      {
        actor_id: USER_A,
        action: 'entitlement_set',
        target_user_id: USER_B,
        // The seed gives B a manual premium entitlement.
        details: {
          tier: 'free',
          validUntil: '2027-01-01T00:00:00+00:00',
          previous: { tier: 'premium', validUntil: null },
        },
      },
      {
        actor_id: USER_A,
        action: 'feature_flag_set',
        target_user_id: null,
        details: { key: 'ai_kill_switch', enabled: true },
      },
    ]);
  });

  it('answer P0002 for an unknown user', async () => {
    const missing = '00000000-0000-4000-8000-0000000000ff';
    const result = await asApi(db, USER_A, { admin: USER_A })((tx) =>
      code(tx.execute(sql`select app.admin_set_ai_quota(${missing}::uuid, 5)`)),
    );
    expect(result).toBe('P0002');
  });

  it('let only admins read the audit log, and nobody write it directly', async () => {
    const seen = await asApi(db, USER_B, { admin: USER_A })(async (tx) => {
      await tx.execute(sql`set local role postgres`);
      await tx.execute(
        sql`insert into app.admin_audit_log (actor_id, action, details) values (${USER_A}, 'feature_flag_set', '{}')`,
      );
      await tx.execute(sql`select set_config('role', 'enduva_api', true)`);
      const asUser = (await tx.execute(sql`select from app.admin_audit_log`)).rows.length;
      const write = await code(
        tx.execute(
          sql`insert into app.admin_audit_log (actor_id, action, details) values (${USER_B}, 'feature_flag_set', '{}')`,
        ),
      );
      return { asUser, write };
    });
    expect(seen).toEqual({ asUser: 0, write: '42501' });
    const asAdmin = await asApi(db, USER_A, { admin: USER_A })(async (tx) => {
      await tx.execute(sql`select app.admin_set_feature_flag('ai_kill_switch', false)`);
      return (await tx.execute(sql`select from app.admin_audit_log`)).rows.length;
    });
    expect(asAdmin).toBe(1);
  });

  it('let users read their own quota override only, and write none', async () => {
    const result = await asApi(db, USER_B, { admin: USER_A })(async (tx) => {
      await tx.execute(sql`set local role postgres`);
      await tx.execute(
        sql`insert into app.ai_quota_overrides (user_id, daily_quota, updated_by) values (${USER_A}, 1, ${USER_A}),
              (${USER_B}, 2, ${USER_A})`,
      );
      await tx.execute(sql`select set_config('role', 'enduva_api', true)`);
      const rows = (await tx.execute<{ user_id: string }>(sql`select user_id from app.ai_quota_overrides`)).rows;
      const write = await code(tx.execute(sql`update app.ai_quota_overrides set daily_quota = 99`));
      return { rows, write };
    });
    expect(result).toEqual({ rows: [{ user_id: USER_B }], write: '42501' });
  });

  it('keep an audit entry when its target account is deleted, without the target’s ID', async () => {
    const rows = await rolledBack(
      (run) => db.transaction(run),
      async (tx) => {
        await tx.execute(
          sql`insert into app.admin_audit_log (actor_id, action, target_user_id, details)
              values (${USER_A}, 'ai_quota_set', ${USER_B}, '{"dailyQuota": 5}')`,
        );
        await tx.execute(sql`delete from app.profiles where user_id = ${USER_B}`);
        return (await tx.execute(sql`select actor_id, target_user_id from app.admin_audit_log`)).rows;
      },
    );
    expect(rows).toEqual([{ actor_id: USER_A, target_user_id: null }]);
  });
});
