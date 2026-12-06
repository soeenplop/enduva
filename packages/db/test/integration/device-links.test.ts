// Watch link codes (supabase/migrations/…_device_links_security.sql, task 2.8a, ADR-0005): the database sets the
// two-minute expiry, app.consume_device_link() redeems a code once, only while it is unexpired and only for an active
// account, and a request acting for no user sees no code.
import { createHash, randomBytes } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type Database, type Transaction, withPublicApiTx, withUserTx } from '../../src/index.js';
import { adminUrl, apiUrl, attempt, claimsFor, EMAILS, openDatabase, rolledBack, USER_A } from './support.js';

const newHash = () => createHash('sha256').update(randomBytes(32)).digest('hex');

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

  it('sets a two-minute expiry and redeems a code exactly once', async () => {
    const hash = newHash();
    const result = await asUser(async (tx) => {
      const { rows } = await tx.execute<{ id: string; ttl: number }>(
        sql`insert into app.device_links (user_id, code_hash) values (${USER_A}, ${hash})
            returning id, extract(epoch from expires_at - created_at)::int as ttl`,
      );
      return { row: rows[0], first: await consume(tx, hash), second: await consume(tx, hash) };
    });
    expect(result.row?.ttl).toBe(120);
    expect(result.first).toEqual({ linkId: result.row?.id, userId: USER_A, email: EMAILS[USER_A] });
    expect(result.second).toBeNull();
  });

  it('answers NULL for an unknown code', async () => {
    expect(await withPublicApiTx(api, (tx) => consume(tx, newHash()))).toBeNull();
  });

  it("doesn't redeem an expired code", async () => {
    const hash = newHash();
    const link = await rolledBack(
      (run) => admin.transaction(run),
      async (tx) => {
        await tx.execute(
          sql`insert into app.device_links (user_id, code_hash, created_at, expires_at)
              values (${USER_A}, ${hash}, now() - interval '3 minutes', now() - interval '1 minute')`,
        );
        return consume(tx, hash);
      },
    );
    expect(link).toBeNull();
  });

  it('uses up but refuses a code of an account whose deletion was requested', async () => {
    const hash = newHash();
    const result = await rolledBack(
      (run) => admin.transaction(run),
      async (tx) => {
        await tx.execute(sql`insert into app.device_links (user_id, code_hash) values (${USER_A}, ${hash})`);
        await tx.execute(sql`insert into app.account_deletions (user_id) values (${USER_A})`);
        const link = await consume(tx, hash);
        const { rows } = await tx.execute<{ used: boolean }>(
          sql`select consumed_at is not null as used from app.device_links where code_hash = ${hash}`,
        );
        return { link, used: rows[0]?.used };
      },
    );
    expect(result).toEqual({ link: null, used: true });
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
              sql`insert into app.device_links (user_id, code_hash, expires_at)
                  values (${USER_A}, ${newHash()}, now() + interval '1 day')`,
            )
          ).rowCount ?? 0,
      ),
    );
    expect(extended).toEqual({ denied: true });
  });
});
