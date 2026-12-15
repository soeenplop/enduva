// Decoupling from Supabase's `auth` schema (db/migrations/…_auth_decoupling_security.sql, ADR-0010): revoking a
// device asks the worker to end its Watch session at Auth, the API can't read a stored refresh token, the worker finds
// pending ends across users but nothing else, the issued-at cutoff is read-only for the API, suspensions are written by
// the worker only, the share-owner lookup answers a token's owner, and the account ID list covers profiles and
// deletions.
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  type Database,
  type Transaction,
  withPublicApiTx,
  withUserTx,
  withWorkerScanTx,
  withWorkerTx,
} from '../../src/index.js';
import { adminUrl, apiUrl, claimsFor, openDatabase, pgCode, rolledBack, USER_A, USER_B, workerUrl } from './support.js';

/** The SQLSTATE `run` fails with, or undefined if it succeeds. */
async function attempt(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (error) {
    return pgCode(error);
  }
}

/** A Watch of `userId` with a stored refresh token, as the API registers it. */
async function newWatch(tx: Transaction, userId: string): Promise<string> {
  const { rows } = await tx.execute<{ id: string }>(
    sql`insert into app.devices (user_id, kind, auth_session_id) values (${userId}, 'watch', gen_random_uuid())
        returning id`,
  );
  const deviceId = rows[0]!.id;
  await tx.execute(
    sql`insert into app.device_session_secrets (device_id, user_id, auth_session_id, refresh_token_ciphertext)
        select id, user_id, auth_session_id, 'ciphertext' from app.devices where id = ${deviceId}`,
  );
  return deviceId;
}

describe('auth decoupling (ADR-0010)', () => {
  let api: Database;
  let worker: Database;
  let admin: Database;
  beforeAll(() => {
    api = openDatabase(apiUrl());
    worker = openDatabase(workerUrl());
    admin = openDatabase(adminUrl());
  });
  afterAll(async () => {
    await Promise.all([api.$client.end(), worker.$client.end(), admin.$client.end()]);
  });

  const asApi = <T>(user: string, fn: (tx: Transaction) => Promise<T>) =>
    rolledBack((run) => withUserTx(api, claimsFor(user), run), fn);

  it('stamps the stored token when its device is revoked, as the revoking role, and only that one', async () => {
    const stamped = await asApi(USER_A, async (tx) => {
      const revoked = await newWatch(tx, USER_A);
      const kept = await newWatch(tx, USER_A);
      await tx.execute(sql`update app.devices set revoked_at = now() where id = ${revoked}`);
      const { rows } = await tx.execute<{ device_id: string }>(
        sql`select device_id from app.device_session_secrets where end_requested_at is not null`,
      );
      return { rows: rows.map((row) => row.device_id), revoked, kept };
    });
    expect(stamped.rows).toEqual([stamped.revoked]);
  });

  it('never lets the API read a stored refresh token', async () => {
    const error = await attempt(() =>
      asApi(USER_A, async (tx) => {
        await newWatch(tx, USER_A);
        await tx.execute(sql`select refresh_token_ciphertext from app.device_session_secrets`);
      }),
    );
    expect(error).toBe('42501');
  });

  it("lets the worker scan pending ends across users, but not another user's other secrets", async () => {
    const [pending, idle] = await admin.transaction(async (tx) => [
      await newWatch(tx, USER_A),
      await newWatch(tx, USER_B),
    ]);
    try {
      await admin.execute(
        sql`update app.device_session_secrets set end_requested_at = now() where device_id = ${pending}`,
      );
      const { rows } = await withWorkerScanTx(worker, (tx) =>
        tx.execute<{ device_id: string }>(
          sql`select device_id from app.device_session_secrets where device_id in (${pending}, ${idle})`,
        ),
      );
      expect(rows.map((row) => row.device_id)).toEqual([pending]);
    } finally {
      await admin.execute(sql`delete from app.devices where id in (${pending}, ${idle})`);
    }
  });

  it('shows the worker no pending end of a secret that has none', async () => {
    const rows = await withWorkerScanTx(worker, (tx) =>
      tx.execute(sql`select from app.device_session_secrets where end_requested_at is null`),
    );
    expect(rows.rows).toEqual([]);
  });

  it('lets the API read the issued-at cutoff and nobody but the migration role write it', async () => {
    const read = await asApi(USER_A, (tx) => tx.execute(sql`select issued_after from app.auth_cutoff`));
    expect(read.rows).toEqual([]);
    const insert = sql`insert into app.auth_cutoff (issued_after) values (now())`;
    expect(await attempt(() => withUserTx(api, claimsFor(USER_A), (tx) => tx.execute(insert)))).toBe('42501');
    expect(await attempt(() => withWorkerTx(worker, USER_A, (tx) => tx.execute(insert)))).toBe('42501');
  });

  it('lets only the worker suspend, and only the user it acts for', async () => {
    expect(
      await attempt(() =>
        asApi(USER_A, (tx) => tx.execute(sql`insert into app.account_suspensions (user_id) values (${USER_A})`)),
      ),
    ).toBe('42501');
    const own = await rolledBack(
      (run) => withWorkerTx(worker, USER_A, run),
      async (tx) => {
        await tx.execute(sql`insert into app.account_suspensions (user_id) values (${USER_A})`);
        return (await tx.execute(sql`select user_id from app.account_suspensions`)).rows;
      },
    );
    expect(own).toEqual([{ user_id: USER_A }]);
    expect(
      await attempt(() =>
        rolledBack(
          (run) => withWorkerTx(worker, USER_A, run),
          (tx) => tx.execute(sql`insert into app.account_suspensions (user_id) values (${USER_B})`),
        ),
      ),
    ).toBe('42501');
  });

  it("answers a share token's owner to a request acting for nobody, and NULL for an unknown token", async () => {
    const token = 'owner-lookup-test-token-0000000000000000000';
    await admin.execute(
      sql`insert into app.activity_shares (user_id, activity_id, token)
          select user_id, id, ${token} from app.activities where user_id = ${USER_A} and deleted_at is null
            and id not in (select activity_id from app.activity_shares) limit 1`,
    );
    try {
      const owners = await withPublicApiTx(api, async (tx) => {
        const known = await tx.execute<{ owner: string | null }>(
          sql`select app.activity_share_owner(${token}) as owner`,
        );
        const unknown = await tx.execute<{ owner: string | null }>(
          sql`select app.activity_share_owner('no-such-token') as owner`,
        );
        return [known.rows[0]?.owner, unknown.rows[0]?.owner];
      });
      expect(owners).toEqual([USER_A, null]);
    } finally {
      await admin.execute(sql`delete from app.activity_shares where token = ${token}`);
    }
  });

  it('lists the active account user IDs to the worker only', async () => {
    await admin.execute(sql`insert into app.account_deletions (user_id) values (${USER_B})`);
    try {
      const { rows } = await withWorkerScanTx(worker, (tx) =>
        tx.execute<{ id: string }>(sql`select app.active_account_user_ids() as id`),
      );
      const ids = rows.map((row) => row.id);
      expect(ids).toContain(USER_A);
      expect(ids).not.toContain(USER_B);
    } finally {
      await admin.execute(sql`delete from app.account_deletions where user_id = ${USER_B}`);
    }
    expect(await attempt(() => asApi(USER_A, (tx) => tx.execute(sql`select app.active_account_user_ids()`)))).toBe(
      '42501',
    );
  });
});
