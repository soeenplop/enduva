// Watch link codes (db/migrations/…_device_links_security.sql, task 2.8a, ADR-0005): the database sets the
// two-minute expiry, app.consume_device_link() redeems a code once, only while it is unexpired, only for an active
// account and only while the session that created it was not ended here, and a request acting for no user sees no code.
import { createHash, randomBytes, randomUUID } from 'node:crypto';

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
import {
  adminUrl,
  apiUrl,
  attempt,
  claimsFor,
  openDatabase,
  rolledBack,
  USER_A,
  USER_C,
  workerUrl,
} from './support.js';

const newHash = () => createHash('sha256').update(randomBytes(32)).digest('hex');

const consume = async (tx: Transaction, hash: string) =>
  (await tx.execute<{ link: Record<string, unknown> | null }>(sql`select app.consume_device_link(${hash}) as link`))
    .rows[0]?.link ?? null;

describe('app.consume_device_link()', () => {
  let api: Database;
  let admin: Database;
  beforeAll(() => {
    api = openDatabase(apiUrl());
    admin = openDatabase(adminUrl());
  });
  afterAll(async () => {
    await Promise.all([api.$client.end(), admin.$client.end()]);
  });

  const asUser = <T>(fn: (tx: Transaction) => Promise<T>) =>
    rolledBack((run) => withUserTx(api, claimsFor(USER_A), run), fn);

  const asAdmin = <T>(fn: (tx: Transaction) => Promise<T>) => rolledBack((run) => admin.transaction(run), fn);

  it('sets a two-minute expiry and redeems a code exactly once', async () => {
    const hash = newHash();
    const result = await asUser(async (tx) => {
      const { rows } = await tx.execute<{ id: string; ttl: number }>(
        sql`insert into app.device_links (user_id, auth_session_id, code_hash) values (${USER_A}, ${randomUUID()}, ${hash})
              returning id, extract(epoch from expires_at - created_at)::int as ttl`,
      );
      return { row: rows[0], first: await consume(tx, hash), second: await consume(tx, hash) };
    });
    expect(result.row?.ttl).toBe(120);
    expect(result.first).toEqual({ linkId: result.row?.id, userId: USER_A });
    expect(result.second).toBeNull();
  });

  it('answers NULL for an unknown code', async () => {
    expect(await withPublicApiTx(api, (tx) => consume(tx, newHash()))).toBeNull();
  });

  it("doesn't redeem an expired code", async () => {
    const hash = newHash();
    const link = await asAdmin(async (tx) => {
      await tx.execute(
        sql`insert into app.device_links (user_id, auth_session_id, code_hash, created_at, expires_at)
            values (${USER_A}, ${randomUUID()}, ${hash}, now() - interval '3 minutes', now() - interval '1 minute')`,
      );
      return consume(tx, hash);
    });
    expect(link).toBeNull();
  });

  /** Inserts a code of a session of USER_A, runs `before`, then consumes it: the result and whether it was used. */
  const consumeAfter = (before: (tx: Transaction, session: string) => Promise<unknown>) =>
    asAdmin(async (tx) => {
      const hash = newHash();
      const session = randomUUID();
      await tx.execute(
        sql`insert into app.device_links (user_id, auth_session_id, code_hash) values (${USER_A}, ${session}, ${hash})`,
      );
      await before(tx, session);
      const link = await consume(tx, hash);
      const { rows } = await tx.execute<{ used: boolean }>(
        sql`select consumed_at is not null as used from app.device_links where code_hash = ${hash}`,
      );
      return { link, used: rows[0]?.used };
    });

  it('uses up but refuses a code of an account whose deletion was requested', async () => {
    const result = await consumeAfter((tx) =>
      tx.execute(sql`insert into app.account_deletions (user_id) values (${USER_A})`),
    );
    expect(result).toEqual({ link: null, used: true });
  });

  it('uses up but refuses a code of a suspended account', async () => {
    const result = await consumeAfter((tx) =>
      tx.execute(sql`insert into app.account_suspensions (user_id) values (${USER_A})`),
    );
    expect(result).toEqual({ link: null, used: true });
  });

  it('uses up but refuses a code whose creating session signed out or whose device was revoked', async () => {
    const signedOut = await consumeAfter((tx, session) =>
      tx.execute(sql`insert into app.ended_sessions (session_id, user_id) values (${session}, ${USER_A})`),
    );
    expect(signedOut).toEqual({ link: null, used: true });
    const revoked = await consumeAfter((tx, session) =>
      tx.execute(
        sql`insert into app.devices (user_id, kind, auth_session_id, revoked_at) values (${USER_A}, 'iphone', ${session}, now())`,
      ),
    );
    expect(revoked).toEqual({ link: null, used: true });
  });

  it("can't be bypassed: no user sees the codes, and the API can't mark or extend one", async () => {
    const visible = await withPublicApiTx(
      api,
      async (tx) => (await tx.execute(sql`select 1 from app.device_links`)).rowCount,
    );
    expect(visible).toBe(0);
    for (const set of ['consumed_at = null', 'expires_at = expires_at']) {
      const outcome = await attempt(() =>
        asUser(async (tx) => (await tx.execute(sql.raw(`update app.device_links set ${set}`))).rowCount ?? 0),
      );
      expect(outcome).toEqual({ denied: true });
    }
    const extended = await attempt(() =>
      asUser(
        async (tx) =>
          (
            await tx.execute(
              sql`insert into app.device_links (user_id, auth_session_id, code_hash, expires_at)
                  values (${USER_A}, gen_random_uuid(), ${newHash()}, now() + interval '1 day')`,
            )
          ).rowCount ?? 0,
      ),
    );
    expect(extended).toEqual({ denied: true });
  });
});

describe('worker isolation on app.device_links', () => {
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

  it('denies enduva_worker reads while still cascading on profile deletion', async () => {
    expect(
      await attempt(() =>
        withWorkerTx(
          worker,
          USER_A,
          async (tx) => (await tx.execute(sql`select 1 from app.device_links`)).rowCount ?? 0,
        ),
      ),
    ).toEqual({ denied: true });
    expect(
      await attempt(() =>
        withWorkerScanTx(worker, async (tx) => (await tx.execute(sql`select 1 from app.device_links`)).rowCount ?? 0),
      ),
    ).toEqual({ denied: true });

    const hash = newHash();
    try {
      await withUserTx(api, claimsFor(USER_C), async (tx) => {
        await tx.execute(sql`insert into app.profiles (user_id) values (${USER_C})`);
        await tx.execute(
          sql`insert into app.device_links (user_id, auth_session_id, code_hash)
              values (${USER_C}, gen_random_uuid(), ${hash})`,
        );
      });
      await withWorkerTx(worker, USER_C, (tx) => tx.execute(sql`delete from app.profiles`));
      const { rows } = await admin.execute<{ n: number }>(
        sql`select count(*)::int as n from app.device_links where code_hash = ${hash}`,
      );
      expect(rows[0]?.n).toBe(0);
    } finally {
      await admin.execute(sql`delete from app.profiles where user_id = ${USER_C}`);
    }
  });
});
