// Watch link codes (supabase/migrations/…_device_links_security.sql, task 2.8a, ADR-0005): the database sets the
// two-minute expiry, app.consume_device_link() redeems a code once, only while it is unexpired, only for an active
// account and only while the session that created it exists at Auth, and a request acting for no user sees no code.
// Revoking a device deletes its session at Auth. Registration's issuer check only accepts an active session of the
// transaction's user, and the sign-out ends only the request's own session.
import { createHash, randomBytes } from 'node:crypto';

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
  EMAILS,
  openDatabase,
  rolledBack,
  USER_A,
  USER_B,
  USER_C,
  workerUrl,
} from './support.js';

const newHash = () => createHash('sha256').update(randomBytes(32)).digest('hex');

/** A session of USER_A at Auth, as Auth stores it (the columns that matter here). */
const newSession = async (tx: Transaction) =>
  (
    await tx.execute<{ id: string }>(
      sql`insert into auth.sessions (id, user_id, created_at, updated_at) values (gen_random_uuid(), ${USER_A}, now(), now())
          returning id`,
    )
  ).rows[0]!.id;

const consume = async (tx: Transaction, hash: string) =>
  (await tx.execute<{ link: Record<string, unknown> | null }>(sql`select app.consume_device_link(${hash}) as link`))
    .rows[0]?.link ?? null;

describe('app.consume_device_link()', () => {
  let api: Database;
  let admin: Database;
  beforeAll(() => {
    api = openDatabase(apiUrl('direct'));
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
    // The creating session must exist at Auth, outside the API's transaction.
    const session = await admin.transaction(newSession);
    const run = () =>
      asUser(async (tx) => {
        const { rows } = await tx.execute<{ id: string; ttl: number }>(
          sql`insert into app.device_links (user_id, auth_session_id, code_hash) values (${USER_A}, ${session}, ${hash})
              returning id, extract(epoch from expires_at - created_at)::int as ttl`,
        );
        return { row: rows[0], first: await consume(tx, hash), second: await consume(tx, hash) };
      });
    let result: Awaited<ReturnType<typeof run>>;
    try {
      result = await run();
    } finally {
      await admin.execute(sql`delete from auth.sessions where id = ${session}`);
    }
    expect(result.row?.ttl).toBe(120);
    expect(result.first).toEqual({ linkId: result.row?.id, userId: USER_A, email: EMAILS[USER_A] });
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
            values (${USER_A}, ${await newSession(tx)}, ${hash}, now() - interval '3 minutes', now() - interval '1 minute')`,
      );
      return consume(tx, hash);
    });
    expect(link).toBeNull();
  });

  /** Inserts a code of USER_A's new session, runs `before`, then consumes it: the result and whether it was used. */
  const consumeAfter = (before: (tx: Transaction, session: string) => Promise<unknown>) =>
    asAdmin(async (tx) => {
      const hash = newHash();
      const session = await newSession(tx);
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

  it('uses up but refuses a code whose creating session signed out or expired at Auth', async () => {
    expect(await consumeAfter((tx, id) => tx.execute(sql`delete from auth.sessions where id = ${id}`))).toEqual({
      link: null,
      used: true,
    });
    expect(
      await consumeAfter((tx, id) => tx.execute(sql`update auth.sessions set not_after = now() where id = ${id}`)),
    ).toEqual({ link: null, used: true });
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

describe('revoking a device', () => {
  let api: Database;
  let admin: Database;
  beforeAll(() => {
    api = openDatabase(apiUrl('direct'));
    admin = openDatabase(adminUrl());
  });
  afterAll(async () => {
    await Promise.all([api.$client.end(), admin.$client.end()]);
  });

  it("ends the device's session at Auth with its refresh tokens, and no other session", async () => {
    const [watch, other] = await admin.transaction(async (tx) => [await newSession(tx), await newSession(tx)]);
    await admin.execute(
      sql`insert into auth.refresh_tokens (token, user_id, session_id, revoked) values (${newHash()}, ${USER_A}, ${watch}, false)`,
    );
    const sessions = async () =>
      (
        await admin.execute<{ id: string; tokens: number }>(
          sql`select s.id, (select count(*)::int from auth.refresh_tokens r where r.session_id = s.id) as tokens
              from auth.sessions s where s.id in (${watch}, ${other}) order by s.id = ${watch} desc`,
        )
      ).rows;
    try {
      await withUserTx(api, claimsFor(USER_A), async (tx) => {
        await tx.execute(
          sql`insert into app.devices (user_id, kind, auth_session_id) values (${USER_A}, 'watch', ${watch})`,
        );
        await tx.execute(sql`update app.devices set last_seen_at = now() where auth_session_id = ${watch}`);
      });
      expect(await sessions()).toEqual([
        { id: watch, tokens: 1 },
        { id: other, tokens: 0 },
      ]);
      await withUserTx(api, claimsFor(USER_A), (tx) =>
        tx.execute(sql`update app.devices set revoked_at = now() where auth_session_id = ${watch}`),
      );
      expect(await sessions()).toEqual([{ id: other, tokens: 0 }]);
    } finally {
      await admin.execute(sql`delete from app.devices where auth_session_id = ${watch}`);
      await admin.execute(sql`delete from auth.sessions where id in (${watch}, ${other})`);
    }
  });
});

describe('app.lock_device_link_issuer() and app.end_current_session()', () => {
  let api: Database;
  let admin: Database;
  beforeAll(() => {
    api = openDatabase(apiUrl('direct'));
    admin = openDatabase(adminUrl());
  });
  afterAll(async () => {
    await Promise.all([api.$client.end(), admin.$client.end()]);
  });

  const issuerActive = (user: string, session: string) =>
    withUserTx(api, claimsFor(user), async (tx) => {
      const { rows } = await tx.execute<{ active: boolean }>(
        sql`select app.lock_device_link_issuer(${session}::uuid) as active`,
      );
      return rows[0]?.active;
    });

  it("accepts only an active session of the transaction's user", async () => {
    const [session, expired] = await admin.transaction(async (tx) => [await newSession(tx), await newSession(tx)]);
    await admin.execute(sql`update auth.sessions set not_after = now() - interval '1 minute' where id = ${expired}`);
    try {
      expect(await issuerActive(USER_A, session)).toBe(true);
      expect(await issuerActive(USER_B, session)).toBe(false);
      expect(await issuerActive(USER_A, expired)).toBe(false);
      expect(await issuerActive(USER_A, '00000000-0000-4000-8000-000000000000')).toBe(false);
    } finally {
      await admin.execute(sql`delete from auth.sessions where id in (${session}, ${expired})`);
    }
  });

  it("ends only the request's own session", async () => {
    const [own, other] = await admin.transaction(async (tx) => [await newSession(tx), await newSession(tx)]);
    const end = (user: string) =>
      withUserTx(api, { ...claimsFor(user), session_id: own }, (tx) =>
        tx.execute(sql`select app.end_current_session()`),
      );
    const left = async () =>
      (
        await admin.execute<{ id: string }>(
          sql`select id from auth.sessions where id in (${own}, ${other}) order by id = ${own} desc`,
        )
      ).rows.map((row) => row.id);
    try {
      // Another user naming this session in their claims ends nothing.
      await end(USER_B);
      expect(await left()).toEqual([own, other]);
      await end(USER_A);
      expect(await left()).toEqual([other]);
    } finally {
      await admin.execute(sql`delete from auth.sessions where id in (${own}, ${other})`);
    }
  });
});

describe('worker isolation on app.device_links', () => {
  let api: Database;
  let worker: Database;
  let admin: Database;
  beforeAll(() => {
    api = openDatabase(apiUrl('direct'));
    worker = openDatabase(workerUrl('direct'));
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
