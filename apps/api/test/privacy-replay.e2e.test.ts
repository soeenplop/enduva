// Privacy-log replay (task G1.3, ADR-0007) against the LOCAL Supabase stack and the log's local stand-in. Each case
// builds the state a restore would leave behind (the database and Storage from before the event, the log from after
// it) and checks that replay brings back what the log says: deleted accounts gone, the latest consent per purpose,
// purged health data purged. Replaying twice changes nothing, and a replay that fails resumes to completion.
import { randomUUID } from 'node:crypto';

import { consentVersions } from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { authUserDeleter } from '../src/account-deletion/auth-admin.js';
import type { PurgeDeps } from '../src/account-deletion/purge.js';
import { PrivacyLogMismatchError } from '../src/privacy-log/binding.js';
import { type PrivacyLog, postgresPrivacyLog } from '../src/privacy-log/log.js';
import { type ReplayDeps, replayExitCode, replayPrivacyLog } from '../src/privacy-log/replay.js';
import { deleteUserObjects, type Storage, supabaseStorage } from '../src/storage/storage.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser } from './local-supabase.js';
import { privacyLogStandIn, type StandIn } from './privacy-log-standin.js';

const auth = localAuth();
if (auth === undefined) console.warn('[skipped] local Supabase is not running: replay e2e tests need `db:start`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const WORKER_URL = 'postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:54322/postgres';
const BUCKET = 'e2e-replay-files';

describe.skipIf(auth === undefined)('privacy-log replay (e2e, local Supabase)', () => {
  let admin: Database;
  let api: Database;
  let worker: Database;
  let storage: Storage;
  let purge: PurgeDeps;
  // A fresh, empty log per test: replay applies the whole log, so cases must not see each other's events.
  let standIn: StandIn;
  let log: PrivacyLog;
  const users: string[] = [];

  beforeAll(async () => {
    const projectUrl = auth!.issuer.replace(/\/auth\/v1$/, '');
    const response = await fetch(`${projectUrl}/storage/v1/bucket`, {
      method: 'POST',
      headers: {
        apikey: auth!.secretKey,
        authorization: `Bearer ${auth!.secretKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ id: BUCKET, name: BUCKET, public: false }),
    });
    // 400/409: it exists from an earlier run.
    await response.body?.cancel();
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    api = createDatabase({ connectionString: LOCAL_POOLER_URL, max: 2 });
    worker = createDatabase({ connectionString: WORKER_URL, max: 2 });
    storage = supabaseStorage(projectUrl, auth!.secretKey);
    purge = {
      db: worker,
      deleteAuthUser: authUserDeleter(projectUrl, auth!.secretKey),
      deleteObjects: (userId) => deleteUserObjects(storage, userId),
      revokeAppleToken: () => Promise.resolve(),
    };
  });

  beforeEach(async () => {
    await log?.close();
    await standIn?.drop();
    standIn = await privacyLogStandIn();
    log = postgresPrivacyLog(standIn.url);
  });

  afterAll(async () => {
    await log?.close();
    await standIn?.drop();
    const ids = users.map((id) => sql`${id}::uuid`);
    if (ids.length > 0)
      await admin.execute(sql`delete from app.account_deletions where user_id in (${sql.join(ids, sql`, `)})`);
    await Promise.allSettled(users.map((userId) => deleteUser(auth!, userId)));
    await Promise.allSettled(users.map((userId) => deleteUserObjects(storage, userId)));
    await Promise.all([admin.$client.end(), api.$client.end(), worker.$client.end()]);
  });

  const deps = (overrides: Partial<ReplayDeps> = {}): ReplayDeps => ({ api, purge, ...overrides });

  /** A user with a profile, a device and a file, as the restored database and Storage hold them. */
  async function restoredUser(): Promise<string> {
    const { userId, sessionId } = await newUser(auth!);
    users.push(userId);
    await admin.execute(sql`insert into app.profiles (user_id) values (${userId})`);
    await admin.execute(
      sql`insert into app.devices (user_id, kind, auth_session_id) values (${userId}, 'web', ${sessionId})`,
    );
    await storage.upload(BUCKET, `${userId}/a.txt`, new Uint8Array([1, 2, 3]), 'text/plain');
    return userId;
  }

  const grantRow = (userId: string, purpose: string) =>
    admin.execute(
      sql`insert into app.consents (user_id, purpose, consent_version, granted_source)
          values (${userId}, ${purpose}, ${consentVersions.health_data}, 'web')`,
    );

  const revokedAt = async (userId: string, purpose: string) =>
    (
      await admin.execute<{ at: string }>(
        sql`select revoked_at as at from app.consents where user_id = ${userId} and purpose = ${purpose}
            and revoked_at is not null`,
      )
    ).rows.map((row) => new Date(row.at))[0];

  /** Everything of the user that a deletion must remove, and their consents. */
  async function stateOf(userId: string) {
    const { rows } = await admin.execute<{ profiles: number; auth_users: number; completed: boolean | null }>(
      sql`select (select count(*)::int from app.profiles where user_id = ${userId}) as profiles,
                 (select count(*)::int from auth.users where id = ${userId}) as auth_users,
                 (select completed_at is not null from app.account_deletions where user_id = ${userId}) as completed`,
    );
    const { rows: consents } = await admin.execute<{ purpose: string; version: string; active: boolean }>(
      sql`select purpose, consent_version as version, revoked_at is null as active from app.consents
          where user_id = ${userId} order by purpose, granted_at, revoked_at nulls last`,
    );
    const objects = await storage.listObjects(BUCKET, userId);
    return { ...rows[0], objects: objects.length, consents };
  }

  it('removes an account deleted after the backup, and one whose marker predates the backup', async () => {
    const [after, marked] = [await restoredUser(), await restoredUser()];
    // `marked` asked for deletion before the backup: its event, then its marker...
    await log.append({ type: 'account_deletion', userId: marked });
    await admin.execute(sql`insert into app.account_deletions (user_id) values (${marked})`);
    // ...then the backup is taken (the database and Storage as they are now are what the restore brings back), and
    // its purge ran only after the backup. `after` asked for deletion after the backup: only the log knows.
    // The steps a few milliseconds apart, and compared at Postgres' microsecond precision (the exact text of both
    // timestamps, same format, so they order as strings): a millisecond Date can make them equal.
    const pause = () => new Promise((resolve) => setTimeout(resolve, 5));
    await pause();
    const { rows: backup } = await admin.execute<{ at: string }>(
      sql`select to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at`,
    );
    const backupAt = backup[0]!.at;
    await pause();
    await log.append({ type: 'account_deletion', userId: after });
    const bystander = await restoredUser();
    const logged = new Map<string, string>();
    for await (const event of log.events()) logged.set(event.userId, event.recordedAtText);
    expect(logged.get(marked)! < backupAt).toBe(true);
    expect(logged.get(after)! > backupAt).toBe(true);

    expect(await replayPrivacyLog(log, deps())).toEqual({
      accounts: 2,
      pending: 0,
      consents: 0,
      purges: 0,
    });
    for (const userId of [after, marked])
      expect(await stateOf(userId)).toEqual({ profiles: 0, auth_users: 0, completed: true, objects: 0, consents: [] });
    expect(await stateOf(bystander)).toMatchObject({ profiles: 1, auth_users: 1, completed: null, objects: 1 });
  });

  it('removes objects a Storage restore brought back for an account whose deletion had completed', async () => {
    const userId = await restoredUser();
    await log.append({ type: 'account_deletion', userId });
    await replayPrivacyLog(log, deps());
    // Storage is restored from a sync taken before the deletion.
    await storage.upload(BUCKET, `${userId}/a.txt`, new Uint8Array([1]), 'text/plain');
    await replayPrivacyLog(log, deps());
    expect(await stateOf(userId)).toMatchObject({ completed: true, objects: 0 });
  });

  it('sets each purpose to its latest event and never touches deleted accounts', async () => {
    const userId = await restoredUser();
    // Restored: health data granted, AI coach never decided. After the backup: health data withdrawn, AI coach
    // granted then withdrawn then granted again.
    await grantRow(userId, 'health_data');
    const change = (purpose: 'health_data' | 'ai_coach', granted: boolean) =>
      log.append({
        type: 'consent_change',
        userId,
        purpose,
        granted,
        consentVersion: granted ? consentVersions[purpose] : null,
        source: 'ios',
      });
    await change('health_data', true);
    await change('ai_coach', true);
    await change('health_data', false);
    await change('ai_coach', false);
    await change('ai_coach', true);

    expect(await replayPrivacyLog(log, deps())).toMatchObject({ consents: 2 });
    expect((await stateOf(userId)).consents).toEqual([
      { purpose: 'ai_coach', version: consentVersions.ai_coach, active: true },
      { purpose: 'health_data', version: consentVersions.health_data, active: false },
    ]);
    // The withdrawal keeps its logged time, so a restore doesn't restart the grace period before the purge.
    let withdrawnAt: Date | undefined;
    for await (const event of log.events())
      if (event.type === 'consent_change' && event.purpose === 'health_data' && !event.granted)
        withdrawnAt = event.recordedAt;
    expect(await revokedAt(userId, 'health_data')).toEqual(withdrawnAt);
  });

  it('keeps the first of repeated withdrawals, and starts over after a grant', async () => {
    const [repeated, regranted] = [await restoredUser(), await restoredUser()];
    // Restored: both have an active grant. After the backup: withdrawn at T1, withdrawn again at T2 (a no-op the
    // endpoint logs too); the second user re-granted in between, so its withdrawal period starts at T2.
    for (const userId of [repeated, regranted]) await grantRow(userId, 'health_data');
    const change = (userId: string, granted: boolean) =>
      log.append({
        type: 'consent_change',
        userId,
        purpose: 'health_data',
        granted,
        consentVersion: granted ? consentVersions.health_data : null,
        source: 'web',
      });
    await change(repeated, false);
    await change(regranted, false);
    await change(regranted, true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await change(repeated, false);
    await change(regranted, false);
    const withdrawals = new Map<string, Date[]>();
    for await (const event of log.events())
      if (event.type === 'consent_change' && !event.granted)
        withdrawals.set(event.userId, [...(withdrawals.get(event.userId) ?? []), event.recordedAt]);

    await replayPrivacyLog(log, deps());
    expect(await revokedAt(repeated, 'health_data')).toEqual(withdrawals.get(repeated)![0]);
    expect(await revokedAt(regranted, 'health_data')).toEqual(withdrawals.get(regranted)![1]);
  });

  it('refuses a log that replaced the one this database is bound to', async () => {
    await replayPrivacyLog(log, deps());
    const replaced = await privacyLogStandIn({ instanceId: randomUUID() });
    const replacedLog = postgresPrivacyLog(replaced.url);
    try {
      await expect(replayPrivacyLog(replacedLog, deps())).rejects.toBeInstanceOf(PrivacyLogMismatchError);
    } finally {
      await replacedLog.close();
      await replaced.drop();
    }
  });

  it('restores a withdrawal period that began after the backup when the backup already holds an older one', async () => {
    const userId = await restoredUser();
    const change = (granted: boolean) =>
      log.append({
        type: 'consent_change',
        userId,
        purpose: 'health_data',
        granted,
        consentVersion: granted ? consentVersions.health_data : null,
        source: 'web',
      });
    // Before the backup: granted, then withdrawn at T1. The backup holds that revoked row.
    await change(true);
    await grantRow(userId, 'health_data');
    await change(false);
    await admin.execute(
      sql`update app.consents set revoked_at = now(), revoked_source = 'web'
          where user_id = ${userId} and revoked_at is null`,
    );
    // After the backup: granted again at T2, withdrawn at T3.
    await new Promise((resolve) => setTimeout(resolve, 20));
    await change(true);
    await change(false);
    const times: { granted: boolean; at: Date }[] = [];
    for await (const event of log.events())
      if (event.type === 'consent_change' && event.userId === userId)
        times.push({ granted: event.granted, at: event.recordedAt });
    const [t2, t3] = [times[2]!.at, times[3]!.at];

    const periods = async () =>
      (
        await admin.execute<{ granted_at: string; revoked_at: string }>(
          sql`select granted_at, revoked_at from app.consents where user_id = ${userId} order by granted_at`,
        )
      ).rows.map((row) => ({ granted: new Date(row.granted_at), revoked: new Date(row.revoked_at) }));
    await replayPrivacyLog(log, deps());
    const restored = await periods();
    expect(restored).toHaveLength(2);
    // The latest withdrawal on record is T3: the grace period runs from it.
    expect(restored[1]).toEqual({ granted: t2, revoked: t3 });
    // A retry changes nothing.
    await replayPrivacyLog(log, deps());
    expect(await periods()).toEqual(restored);
  });

  // Logging off and on again (ADR-0007 → Modes): changes made while it was off are only in the restored database.
  it('never reinstates a logged grant over a newer withdrawal the backup holds from while logging was off', async () => {
    const userId = await restoredUser();
    // Logged: the grant at T1. Logging off: the user withdraws at T2. The backup is taken after T2. Logging on again.
    await log.append({
      type: 'consent_change',
      userId,
      purpose: 'health_data',
      granted: true,
      consentVersion: consentVersions.health_data,
      source: 'web',
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await grantRow(userId, 'health_data');
    await admin.execute(
      sql`update app.consents set revoked_at = now(), revoked_source = 'web' where user_id = ${userId} and revoked_at is null`,
    );
    await replayPrivacyLog(log, deps());
    expect((await stateOf(userId)).consents).toEqual([
      { purpose: 'health_data', version: consentVersions.health_data, active: false },
    ]);
    // Replaying again changes nothing.
    await replayPrivacyLog(log, deps());
    expect((await stateOf(userId)).consents).toHaveLength(1);
  });

  it('starts the grace period at the first logged withdrawal after a grant the backup holds from while logging was off', async () => {
    const userId = await restoredUser();
    const withdraw = () =>
      log.append({
        type: 'consent_change',
        userId,
        purpose: 'health_data',
        granted: false,
        consentVersion: null,
        source: 'web',
      });
    const pause = () => new Promise((resolve) => setTimeout(resolve, 20));
    // Logged: withdrawn at T0 and T1. Logging off: granted again at T2 (the backup holds it). Logging on: 9 withdrawals
    // (indices 2..10) so ordinal ordering is verified numerically (2 before 10).
    await withdraw();
    await pause();
    await withdraw();
    await pause();
    await grantRow(userId, 'health_data');
    await pause();
    for (let i = 0; i < 9; i += 1) {
      await withdraw();
      if (i < 8) await pause();
    }
    const times: Date[] = [];
    for await (const event of log.events()) if (event.userId === userId) times.push(event.recordedAt);
    expect(times).toHaveLength(11);

    await replayPrivacyLog(log, deps());
    // Index 2 (the first withdrawal after the restored grant), not index 0/1 or index 10.
    expect(await revokedAt(userId, 'health_data')).toEqual(times[2]);
    await replayPrivacyLog(log, deps());
    expect(await revokedAt(userId, 'health_data')).toEqual(times[2]);
  });

  it('never recreates an obsolete logged grant or restarts the grace period on a no-op withdrawal after a restored withdrawal', async () => {
    const userId = await restoredUser();
    const change = (granted: boolean) =>
      log.append({
        type: 'consent_change',
        userId,
        purpose: 'health_data',
        granted,
        consentVersion: granted ? consentVersions.health_data : null,
        source: 'web',
      });
    const pause = () => new Promise((resolve) => setTimeout(resolve, 20));
    // Logged: granted at T0, withdrawn at T1.
    await change(true);
    await pause();
    await change(false);
    await pause();
    // Logging off: granted again at T2 and withdrawn at T3; backup taken after T3.
    await grantRow(userId, 'health_data');
    await pause();
    await admin.execute(
      sql`update app.consents set revoked_at = now(), revoked_source = 'web'
          where user_id = ${userId} and revoked_at is null`,
    );
    const restoredRevoked = await revokedAt(userId, 'health_data');
    expect(restoredRevoked).not.toBeNull();
    // Logging on again: a no-op withdrawal is logged at T4.
    await pause();
    await change(false);

    const rowsOf = async () =>
      (
        await admin.execute<{ revoked_at: string | null }>(
          sql`select revoked_at from app.consents where user_id = ${userId} and purpose = 'health_data'`,
        )
      ).rows;

    await replayPrivacyLog(log, deps());
    expect(await rowsOf()).toHaveLength(1);
    expect(await revokedAt(userId, 'health_data')).toEqual(restoredRevoked);
    await replayPrivacyLog(log, deps());
    expect(await rowsOf()).toHaveLength(1);
    expect(await revokedAt(userId, 'health_data')).toEqual(restoredRevoked);
  });

  it('preserves Postgres microsecond precision when ordering a logged withdrawal against a restored grant', async () => {
    const userId = await restoredUser();
    const withdraw = () =>
      log.append({
        type: 'consent_change',
        userId,
        purpose: 'health_data',
        granted: false,
        consentVersion: null,
        source: 'web',
      });
    // Append T1 until it has room inside the same millisecond for a strictly later T2.
    let t1Text = '';
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await withdraw();
      const events: string[] = [];
      for await (const event of log.events()) if (event.userId === userId) events.push(event.recordedAtText);
      const latest = events.at(-1)!;
      const us = Number(latest.slice(-4, -1));
      if (us < 990) {
        t1Text = latest;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    expect(t1Text).not.toBe('');
    // Restored grant at T2 = T1 + 5 microseconds (strictly after T1, yet identical JS Date millisecond).
    await grantRow(userId, 'health_data');
    await admin.execute(
      sql`update app.consents set granted_at = ${t1Text}::timestamptz + interval '5 microseconds'
          where user_id = ${userId} and purpose = 'health_data'`,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    await withdraw();
    const events: Date[] = [];
    for await (const event of log.events()) if (event.userId === userId) events.push(event.recordedAt);
    const t3 = events.at(-1)!;

    await replayPrivacyLog(log, deps());
    expect(await revokedAt(userId, 'health_data')).toEqual(t3);
  });

  it('keeps a newer grant the backup holds over an older logged withdrawal', async () => {
    const userId = await restoredUser();
    // Logged: the withdrawal. Logging off: the user grants again; the backup holds that grant.
    await log.append({
      type: 'consent_change',
      userId,
      purpose: 'health_data',
      granted: false,
      consentVersion: null,
      source: 'web',
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await grantRow(userId, 'health_data');
    await replayPrivacyLog(log, deps());
    expect((await stateOf(userId)).consents).toEqual([
      { purpose: 'health_data', version: consentVersions.health_data, active: true },
    ]);
  });

  it('restores the consent of an Auth user who had no profile yet when the backup was taken', async () => {
    const { userId } = await newUser(auth!);
    users.push(userId);
    await log.append({
      type: 'consent_change',
      userId,
      purpose: 'health_data',
      granted: true,
      consentVersion: consentVersions.health_data,
      source: 'ios',
    });
    expect(await replayPrivacyLog(log, deps())).toMatchObject({ consents: 1 });
    expect(await stateOf(userId)).toMatchObject({
      profiles: 1,
      consents: [{ purpose: 'health_data', version: consentVersions.health_data, active: true }],
    });
    const { rows } = await admin.execute(sql`select from app.user_settings where user_id = ${userId}`);
    expect(rows).toHaveLength(1);
  });

  it('re-runs health-data purges up to their time, and refuses a log with purges it cannot run', async () => {
    const [kept, deleted] = [await restoredUser(), await restoredUser()];
    await log.append({ type: 'health_data_purge', userId: kept, before: '2026-11-01T00:00:00.000Z' });
    await log.append({ type: 'health_data_purge', userId: kept, before: '2026-11-20T00:00:00.000Z' });
    await log.append({ type: 'health_data_purge', userId: kept, before: '2026-11-10T00:00:00.000Z' });
    await log.append({ type: 'health_data_purge', userId: deleted, before: '2026-11-10T00:00:00.000Z' });
    await log.append({ type: 'account_deletion', userId: deleted });

    // Nothing is applied, not even the deletion, while the purge isn't available (issue #212).
    await expect(replayPrivacyLog(log, deps())).rejects.toThrow(/no health-data purge/);
    expect(await stateOf(deleted)).toMatchObject({ profiles: 1, completed: null });

    const purged: [string, string][] = [];
    const purgeHealthData = (userId: string, before: string) => {
      purged.push([userId, before]);
      return Promise.resolve();
    };
    expect(await replayPrivacyLog(log, deps({ purgeHealthData }))).toMatchObject({ accounts: 1, purges: 1 });
    // Up to the latest purge, which covers the earlier ones; the deleted account is purged as a whole instead.
    expect(purged).toEqual([[kept, '2026-11-20T00:00:00.000Z']]);
  });

  it('changes nothing when replayed twice', async () => {
    const [gone, stays] = [await restoredUser(), await restoredUser()];
    await grantRow(stays, 'health_data');
    await log.append({ type: 'account_deletion', userId: gone });
    await log.append({
      type: 'consent_change',
      userId: stays,
      purpose: 'ai_nutrition',
      granted: true,
      consentVersion: consentVersions.ai_nutrition,
      source: 'web',
    });
    await replayPrivacyLog(log, deps());
    const first = [await stateOf(gone), await stateOf(stays)];
    const { rows: before } = await admin.execute(sql`select * from app.consents where user_id = ${stays} order by id`);
    await replayPrivacyLog(log, deps());
    expect([await stateOf(gone), await stateOf(stays)]).toEqual(first);
    expect((await admin.execute(sql`select * from app.consents where user_id = ${stays} order by id`)).rows).toEqual(
      before,
    );
  });

  it.each(['objects', 'auth user'] as const)('resumes to completion after failing at the %s step', async (step) => {
    const userId = await restoredUser();
    await log.append({ type: 'account_deletion', userId });
    const crash = () => Promise.reject(new Error(`crash at ${step}`));
    const failing = deps({
      purge: {
        ...purge,
        ...(step === 'objects' ? { deleteObjects: crash } : { deleteAuthUser: crash }),
      },
    });
    await expect(replayPrivacyLog(log, failing)).rejects.toThrow(`crash at ${step}`);
    // The marker landed before the crash: the account is disabled, and its rows are already gone.
    expect(await stateOf(userId)).toMatchObject({ profiles: 0, completed: false });
    await replayPrivacyLog(log, deps());
    expect(await stateOf(userId)).toEqual({ profiles: 0, auth_users: 0, completed: true, objects: 0, consents: [] });
  });

  it('reports a deletion held by a restored running job, and clears it with the workers stopped', async () => {
    const userId = await restoredUser();
    await log.append({ type: 'account_deletion', userId });
    // The backup caught a job of the user mid-run; after the restore no worker runs it.
    await admin.execute(
      sql`insert into pgboss.job (name, data, state) values ('smoke', ${JSON.stringify({ userId })}::jsonb, 'active')`,
    );
    const held = await replayPrivacyLog(log, deps());
    expect(held).toMatchObject({ accounts: 1, pending: 1 });
    expect(replayExitCode(held)).toBe(2);

    const cleared = await replayPrivacyLog(log, deps({ workersStopped: true }));
    expect(cleared).toMatchObject({ accounts: 1, pending: 0 });
    expect(replayExitCode(cleared)).toBe(0);
    const { rows } = await admin.execute(sql`select from pgboss.job where data ->> 'userId' = ${userId}`);
    expect(rows).toEqual([]);
    expect(await stateOf(userId)).toMatchObject({ profiles: 0, auth_users: 0, completed: true, objects: 0 });
  });

  it('applies nothing for an event of a user unknown to the restored system but still completes', async () => {
    const userId = randomUUID();
    users.push(userId);
    await log.append({ type: 'account_deletion', userId });
    await log.append({
      type: 'consent_change',
      userId: randomUUID(),
      purpose: 'health_data',
      granted: false,
      consentVersion: null,
      source: 'web',
    });
    expect(await replayPrivacyLog(log, deps())).toEqual({
      accounts: 1,
      pending: 0,
      consents: 0,
      purges: 0,
    });
    expect(await stateOf(userId)).toMatchObject({ profiles: 0, auth_users: 0, completed: true });
  });
});
