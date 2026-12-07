// Connecting Hevy end to end (#293) against the LOCAL Supabase stack and a fake of Hevy's API (test/hevy-fake.ts):
// the key is checked with Hevy, stored encrypted, a sync is queued once, and disconnecting deletes it. Hevy's webhook
// queues a sync for a matching token only, and the worker's poll finds the syncs that are due.
import { randomUUID } from 'node:crypto';

import { createDatabase, type Database, type Transaction, withWorkerScanTx, withWorkerTx } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { decryptApiKey, hevyConfig, webhookTokenHash } from '../src/hevy/hevy-config.js';
import { HEVY_WEBHOOK_LIMIT, HEVY_WEBHOOK_MAX_BYTES } from '../src/hevy/hevy-webhook.controller.js';
import { queueDueHevySyncs } from '../src/hevy/sync.js';
import { type FakeHevy, startFakeHevy } from './hevy-fake.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser, type Session } from './local-supabase.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: Hevy e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const WORKER_URL = 'postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:54322/postgres';
const ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64');
const KEY = 'fake';

describe.skipIf(auth === undefined)('Hevy connection (e2e, local Supabase, fake Hevy)', () => {
  let hevy: FakeHevy;
  let app: NestExpressApplication;
  let unconfigured: NestExpressApplication;
  let admin: Database;
  let worker: Database;
  const users: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    hevy = await startFakeHevy();
    hevy.keys.add(KEY);
    const base = { DATABASE_URL: LOCAL_POOLER_URL, AUTH_ISSUER: auth.issuer };
    app = await createTestApp(
      testEnv({
        ...base,
        HEVY_KEY_ENCRYPTION_KEY: ENCRYPTION_KEY,
        HEVY_API_URL: hevy.url,
        API_PUBLIC_URL: 'https://api.example.test',
      }),
    );
    unconfigured = await createTestApp(testEnv(base));
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    worker = createDatabase({ connectionString: WORKER_URL, max: 2 });
  });

  afterAll(async () => {
    await Promise.all([app?.close(), unconfigured?.close(), hevy?.close()]);
    if (users.length > 0) {
      await admin.execute(
        sql`delete from pgboss.job where name = 'hevy-sync' and data ->> 'userId' = any(${`{${users.join(',')}}`})`,
      );
      await Promise.allSettled(users.map((userId) => deleteUser(auth!, userId)));
    }
    await Promise.all([admin?.$client.end(), worker?.$client.end()]);
  });

  beforeEach(() => {
    if (hevy === undefined) return;
    hevy.calls.length = 0;
    hevy.status = undefined;
  });

  async function user(): Promise<Session> {
    const session = await newUser(auth!);
    users.push(session.userId);
    return session;
  }

  const bearer = (session: Session) => `Bearer ${session.accessToken}`;
  const status = (session: Session) => http(app).get('/v1/integrations/hevy').set('authorization', bearer(session));
  const connect = (session: Session, body: object, target = app) =>
    http(target).put('/v1/integrations/hevy').set('authorization', bearer(session)).send(body);
  const stored = async (userId: string) =>
    (
      await admin.execute<{ ciphertext: string; hash: string; webhook_id: string }>(
        sql`select api_key_ciphertext as ciphertext, webhook_token_hash as hash, webhook_id
            from app.hevy_connections where user_id = ${userId}`,
      )
    ).rows;
  const jobs = async (userId: string) =>
    (
      await admin.execute<{ state: string; singleton_key: string }>(
        sql`select state::text, singleton_key from pgboss.job where name = 'hevy-sync' and data ->> 'userId' = ${userId}`,
      )
    ).rows;

  it('checks the key with Hevy, stores it encrypted with the webhook token hash, and queues one sync', async () => {
    const session = await user();
    expect((await status(session)).body).toEqual({
      connected: false,
      importedAt: null,
      syncedAt: null,
      syncError: null,
      consentRequired: false,
      webhookUrl: null,
    });

    const response = await connect(session, { apiKey: ` ${KEY} ` });
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(hevy.calls).toEqual([{ path: '/v1/user/info', apiKey: KEY }]);
    const [row] = await stored(session.userId);
    expect(row).toBeDefined();
    expect(response.body).toEqual({
      connected: true,
      importedAt: null,
      syncedAt: null,
      syncError: null,
      // A new account has no health-data consent: the sync waits for it.
      consentRequired: true,
      webhookUrl: `https://api.example.test/v1/integrations/hevy/webhook/${row!.webhook_id}`,
      webhookAuthorization: expect.stringMatching(/^Bearer [A-Za-z0-9_-]{43}$/),
    });
    const config = hevyConfig({ HEVY_KEY_ENCRYPTION_KEY: Buffer.from(ENCRYPTION_KEY, 'base64'), HEVY_API_URL: '' })!;
    expect(row!.ciphertext).not.toContain(KEY);
    expect(decryptApiKey(config, session.userId, row!.ciphertext)).toBe(KEY);
    // Bound to its user: another user's row can't use it.
    expect(decryptApiKey(config, randomUUID(), row!.ciphertext)).toBeUndefined();
    const token = (response.body as { webhookAuthorization: string }).webhookAuthorization.slice('Bearer '.length);
    expect(row!.hash).toBe(webhookTokenHash(token));
    expect(await jobs(session.userId)).toEqual([{ state: 'created', singleton_key: session.userId }]);

    // Reconnecting replaces the key and the webhook token; the waiting sync is enough.
    const again = await connect(session, { apiKey: KEY });
    expect(again.status).toBe(200);
    expect((again.body as { webhookUrl: string }).webhookUrl).toBe(response.body.webhookUrl);
    expect(again.body.webhookAuthorization).not.toBe(response.body.webhookAuthorization);
    expect((await stored(session.userId))[0]!.hash).not.toBe(row!.hash);
    expect(await jobs(session.userId)).toHaveLength(1);
    expect((await status(session)).body).toMatchObject({ connected: true, consentRequired: true });
  });

  it('refuses a key Hevy refuses, and answers 503 while Hevy is down or the sync is off', async () => {
    const session = await user();
    expect((await connect(session, { apiKey: 'wrong' })).body).toMatchObject({ status: 400, code: 'hevy_key_invalid' });
    hevy.status = 503;
    expect((await connect(session, { apiKey: KEY })).body).toMatchObject({ status: 503, code: 'hevy_unavailable' });
    hevy.status = 429;
    expect((await connect(session, { apiKey: KEY })).body).toMatchObject({ status: 503, code: 'hevy_unavailable' });
    hevy.status = undefined;
    expect((await connect(session, { apiKey: KEY }, unconfigured)).body).toMatchObject({
      status: 503,
      code: 'hevy_unavailable',
    });
    expect((await connect(session, { apiKey: '' })).body).toMatchObject({ status: 400, code: 'bad_request' });
    expect((await connect(session, { apiKey: KEY, extra: 1 })).body).toMatchObject({ code: 'bad_request' });
    expect(await stored(session.userId)).toEqual([]);
    expect(await jobs(session.userId)).toEqual([]);
  });

  it('refuses a revoked session before sending the key to Hevy', async () => {
    const session = await user();
    expect((await status(session)).status).toBe(200); // creates the profile
    await admin.execute(sql`insert into app.devices (user_id, kind, auth_session_id, revoked_at)
                            values (${session.userId}, 'watch', ${session.sessionId}, now())`);
    expect((await connect(session, { apiKey: KEY })).body).toMatchObject({ status: 401, code: 'device_revoked' });
    expect(hevy.calls).toEqual([]);
    expect(await stored(session.userId)).toEqual([]);
  });

  it('shows the worker a connection only for its own user, and none when acting for no user', async () => {
    const [a, b] = [await user(), await user()];
    for (const session of [a, b]) expect((await connect(session, { apiKey: KEY })).status).toBe(200);
    const read = async (tx: Transaction) =>
      (await tx.execute<{ user_id: string }>(sql`select user_id from app.hevy_connections`)).rows;
    expect(await withWorkerScanTx(worker, read)).toEqual([]);
    expect(await withWorkerTx(worker, a.userId, read)).toEqual([{ user_id: a.userId }]);
  });

  it('disconnects idempotently, deleting the key', async () => {
    const session = await user();
    expect((await connect(session, { apiKey: KEY })).status).toBe(200);
    for (let i = 0; i < 2; i++) {
      const response = await http(app).delete('/v1/integrations/hevy').set('authorization', bearer(session));
      expect(response.status).toBe(204);
    }
    expect(await stored(session.userId)).toEqual([]);
    expect((await status(session)).body).toMatchObject({ connected: false, webhookUrl: null });
  });

  const clearJobs = (userId: string) =>
    admin.execute(sql`delete from pgboss.job where name = 'hevy-sync' and data ->> 'userId' = ${userId}`);
  const webhook = (webhookId: string, authorization?: string) => {
    const request = http(app).post(`/v1/integrations/hevy/webhook/${webhookId}`).send({ workoutId: 'f1085cdb' });
    return authorization === undefined ? request : request.set('authorization', authorization);
  };

  it("queues a sync for Hevy's webhook with the right token only, once while one waits", async () => {
    const session = await user();
    const connected = await connect(session, { apiKey: KEY });
    const { webhookAuthorization } = connected.body as { webhookAuthorization: string };
    const webhookId = (await stored(session.userId))[0]!.webhook_id;
    await clearJobs(session.userId);

    for (const authorization of [undefined, 'Bearer wrong', webhookAuthorization.toLowerCase(), 'Bearer a b']) {
      const response = await webhook(webhookId, authorization);
      expect(response.status).toBe(401);
      expect(response.body).toMatchObject({ code: 'unauthorized' });
    }
    expect((await webhook(randomUUID(), webhookAuthorization)).status).toBe(401);
    expect((await webhook('not-a-uuid', webhookAuthorization)).status).toBe(401);
    expect(await jobs(session.userId)).toEqual([]);

    const response = await webhook(webhookId, webhookAuthorization);
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    // The token alone works too, and a sync already waiting is enough.
    expect((await webhook(webhookId, webhookAuthorization.slice('Bearer '.length))).status).toBe(200);
    expect(await jobs(session.userId)).toEqual([{ state: 'created', singleton_key: session.userId }]);
    // Hevy isn't asked: the job fetches what changed.
    expect(hevy.calls).toEqual([{ path: '/v1/user/info', apiKey: KEY }]);

    // A new token replaces the old one; after disconnecting, the webhook is refused.
    const renewed = ((await connect(session, { apiKey: KEY })).body as { webhookAuthorization: string })
      .webhookAuthorization;
    expect((await webhook(webhookId, webhookAuthorization)).status).toBe(401);
    expect((await webhook(webhookId, renewed)).status).toBe(200);
    await http(app).delete('/v1/integrations/hevy').set('authorization', bearer(session));
    expect((await webhook(webhookId, renewed)).status).toBe(401);
  });

  const consent = (sessions: Session[]) =>
    admin.execute(sql`insert into app.consents (user_id, purpose, consent_version)
                      select unnest(${`{${sessions.map((session) => session.userId).join(',')}}`}::uuid[]), 'health_data', 'v1'`);

  it('polls the syncs that are due: never synced or stale, not with a refused key', async () => {
    const [fresh, stale, synced, refused] = [await user(), await user(), await user(), await user()];
    for (const session of [fresh, stale, synced, refused])
      expect((await connect(session, { apiKey: KEY })).status).toBe(200);
    await consent([fresh, stale, synced, refused]);
    const set = (session: Session, assignment: ReturnType<typeof sql>) =>
      admin.execute(sql`update app.hevy_connections set ${assignment} where user_id = ${session.userId}`);
    await set(stale, sql`synced_at = now() - interval '7 hours'`);
    await set(synced, sql`synced_at = now() - interval '1 hour'`);
    await set(refused, sql`sync_error = 'invalid_key'`);

    await clearJobs(fresh.userId);
    const due = await queueDueHevySyncs(worker);
    expect(due).toEqual(expect.arrayContaining([fresh.userId, stale.userId]));
    expect(await jobs(fresh.userId)).toEqual([{ state: 'created', singleton_key: fresh.userId }]);
    expect(due).not.toContain(synced.userId);
    expect(due).not.toContain(refused.userId);
  });

  it('polls past more never-synced connections without the consent than a batch holds', async () => {
    const sessions = [await user(), await user(), await user(), await user(), await user()];
    for (const session of sessions) expect((await connect(session, { apiKey: KEY })).status).toBe(200);
    const [eligible, stale] = sessions;
    await consent([eligible!, stale!]);
    const ids = sessions.map((session) => session.userId);
    // In one transaction rolled back at the end, so that other connections in the database are not due.
    const due = await admin
      .transaction(async (tx) => {
        await tx.execute(
          sql`update app.hevy_connections set synced_at = now() where user_id <> all(${`{${ids.join(',')}}`})`,
        );
        await tx.execute(sql`update app.hevy_connections set synced_at = now() - interval '7 hours'
                             where user_id = ${stale!.userId}`);
        const { rows } = await tx.execute<{ user_id: string }>(sql`select app.queue_due_hevy_syncs(6, 2) as user_id`);
        throw new Rollback(rows.map((row) => row.user_id));
      })
      .catch((error: unknown) => (error instanceof Rollback ? error.due : Promise.reject(error)));
    expect(due).toEqual([eligible!.userId, stale!.userId]);
  });

  /** Runs `hold` in a transaction on its own connection, then `during` while it is open; commits or rolls back after. */
  async function whileHeld<T>(hold: string, params: unknown[], during: () => Promise<T>, end: 'commit' | 'rollback') {
    const client = await admin.$client.connect();
    try {
      await client.query('begin');
      await client.query(hold, params);
      const pending = during();
      await new Promise((resolve) => setTimeout(resolve, 300));
      await client.query(end);
      return await pending;
    } finally {
      client.release();
    }
  }

  it('answers the webhook at once while a sync holds the connection row', async () => {
    const session = await user();
    const { webhookAuthorization } = (await connect(session, { apiKey: KEY })).body as { webhookAuthorization: string };
    const webhookId = (await stored(session.userId))[0]!.webhook_id;
    await clearJobs(session.userId);
    const answered = await whileHeld(
      'select from app.hevy_connections where user_id = $1 for update',
      [session.userId],
      async () => {
        const started = Date.now();
        const response = await webhook(webhookId, webhookAuthorization);
        return { status: response.status, ms: Date.now() - started };
      },
      'rollback',
    );
    expect(answered.status).toBe(200);
    expect(answered.ms).toBeLessThan(300);
    expect(await jobs(session.userId)).toEqual([{ state: 'created', singleton_key: session.userId }]);
  });

  it('queues no poll job for an account whose purge commits meanwhile', async () => {
    const session = await user();
    expect((await connect(session, { apiKey: KEY })).status).toBe(200);
    await consent([session]);
    await clearJobs(session.userId);
    // The purge's transaction: clear the user's jobs, delete the profile. The poll waits for it, then finds nothing.
    const due = await whileHeld(
      'delete from app.profiles where user_id = $1',
      [session.userId],
      () => queueDueHevySyncs(worker),
      'commit',
    );
    expect(due).not.toContain(session.userId);
    expect(await jobs(session.userId)).toEqual([]);
  });

  it("refuses a webhook body over the limit, and throttles Hevy's calls", async () => {
    const tooLarge = http(app)
      .post(`/v1/integrations/hevy/webhook/${randomUUID()}`)
      .send({ workoutId: 'x'.repeat(HEVY_WEBHOOK_MAX_BYTES) });
    expect((await tooLarge).body).toMatchObject({ status: 413, code: 'payload_too_large' });
    const statuses: number[] = [];
    for (let i = 0; i <= HEVY_WEBHOOK_LIMIT; i += 50)
      statuses.push(
        ...(await Promise.all(Array.from({ length: 50 }, () => webhook(randomUUID(), 'Bearer x')))).map(
          (r) => r.status,
        ),
      );
    expect(statuses.filter((status) => status !== 401 && status !== 429)).toEqual([]);
    expect(statuses.filter((status) => status === 401).length).toBeLessThanOrEqual(HEVY_WEBHOOK_LIMIT);
    expect(statuses.at(-1)).toBe(429);
  });
});

class Rollback extends Error {
  constructor(readonly due: string[]) {
    super('rollback');
  }
}
