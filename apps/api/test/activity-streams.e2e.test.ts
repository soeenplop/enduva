// Activity streams (ADR-0003) against the LOCAL Supabase stack: upload and download through the API, the derived data
// in the detail, consent, cross-tenant denial, the data export, the account deletion and the tombstone purge.
import { randomUUID } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

import { Activity, ActivityStreams, consentVersions, SyncPushResponse } from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { purgeAccount } from '../src/account-deletion/purge.js';
import { removePurgedStreams, STREAM_BUCKET, streamObjectPath } from '../src/activities/streams.js';
import { buildExport } from '../src/data-export/build.js';
import { EXPORT_BUCKET, exportObjectPath } from '../src/data-export/inventory.js';
import { deleteUserObjects, type Storage, supabaseStorage } from '../src/storage/storage.js';
import { SYNC_ENTITIES, SyncRegistry } from '../src/sync/entity.js';
import { purgeUser } from '../src/sync/purge.js';
import { activityData, runStream } from './activity-fixtures.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: activity stream e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const WORKER_URL = 'postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:54322/postgres';

describe.skipIf(auth === undefined)('activity streams (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let admin: Database;
  let worker: Database;
  let storage: Storage;
  const created: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    const supabaseUrl = auth.issuer.replace(/\/auth\/v1$/, '');
    app = await createTestApp(
      testEnv({
        DATABASE_URL: LOCAL_POOLER_URL,
        AUTH_ISSUER: auth.issuer,
        SUPABASE_URL: supabaseUrl,
        SUPABASE_SECRET_KEY: auth.secretKey,
      }),
    );
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    worker = createDatabase({ connectionString: WORKER_URL, max: 2 });
    storage = supabaseStorage(supabaseUrl, auth.secretKey);
  });

  afterAll(async () => {
    await app?.close();
    for (const userId of created) await deleteUserObjects(storage, userId).catch(() => undefined);
    await Promise.allSettled(created.map((userId) => deleteUser(auth!, userId)));
    await Promise.all([admin?.$client.end(), worker?.$client.end()]);
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  async function setConsent(user: Session, granted: boolean) {
    const body = granted
      ? { granted, consentVersion: consentVersions.health_data, source: 'ios' }
      : { granted, source: 'ios' };
    expect(
      (await http(app).put('/v1/me/consents/health_data').set('authorization', bearer(user)).send(body)).status,
    ).toBe(200);
  }
  async function newUser(): Promise<Session> {
    const session = await createUser(auth!);
    created.push(session.userId);
    await setConsent(session, true);
    return session;
  }
  async function newActivity(user: Session): Promise<string> {
    const id = randomUUID();
    const mutations = [
      { mutationId: randomUUID(), entity: 'activity', entityId: id, op: 'upsert', payload: activityData() },
    ];
    const res = await http(app).post('/v1/sync/push').set('authorization', bearer(user)).send({ mutations });
    expect(SyncPushResponse.parse(res.body).results[0]!.status).toBe('applied');
    return id;
  }
  const put = (user: Session, id: string, body: Buffer, type = 'application/gzip') =>
    http(app)
      .put(`/v1/activities/${id}/streams`)
      .set('authorization', bearer(user))
      .set('content-type', type)
      .send(body);
  const download = (user: Session, id: string) =>
    http(app)
      .get(`/v1/activities/${id}/streams`)
      .set('authorization', bearer(user))
      .buffer(true)
      // superagent undoes the `Content-Encoding: gzip`: the body is the JSON file (gzip-encoded exactly once).
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
  const gz = (value: unknown) => gzipSync(JSON.stringify(value));

  it('stores an uploaded stream, serves it back and shows its derived data in the detail', async () => {
    const user = await newUser();
    const id = await newActivity(user);
    const stream = runStream(1200);

    const res = await put(user, id, gz(stream));
    expect(res.status).toBe(200);
    const derived = ActivityStreams.parse(res.body);
    expect(derived).toMatchObject({ sampleCount: 1200, channels: ['lat', 'lng', 'distance', 'heartRate'] });
    expect(derived.splits).toHaveLength(4);

    const detail = Activity.parse(
      (await http(app).get(`/v1/activities/${id}`).set('authorization', bearer(user))).body,
    );
    expect(detail.streams).toEqual(derived);
    expect(detail.version).toBe(1);

    const got = await download(user, id);
    expect(got.status).toBe(200);
    expect(got.headers['content-encoding']).toBe('gzip');
    expect(got.headers['cache-control']).toBe('no-store');
    expect(JSON.parse((got.body as Buffer).toString())).toEqual(stream);
    expect(await storage.download(STREAM_BUCKET, streamObjectPath(user.userId, id))).toBeDefined();

    // A re-import replaces the stream.
    const shorter = runStream(60);
    expect(ActivityStreams.parse((await put(user, id, gz(shorter))).body).sampleCount).toBe(60);
    expect(JSON.parse(((await download(user, id)).body as Buffer).toString())).toEqual(shorter);
  });

  it('refuses invalid uploads, uploads without consent and streams of deleted activities', async () => {
    const user = await newUser();
    const id = await newActivity(user);
    expect((await put(user, id, gz(runStream(5)), 'application/json')).status).toBe(415);
    expect((await put(user, id, Buffer.from('not gzip'))).status).toBe(400);
    expect((await put(user, id, gz({ ...runStream(5), heartRate: [1] }))).status).toBe(400);
    expect((await put(user, randomUUID(), gz(runStream(5)))).status).toBe(404);
    expect((await download(user, id)).status).toBe(404);

    await setConsent(user, false);
    expect((await put(user, id, gz(runStream(5)))).status).toBe(403);
    await setConsent(user, true);
    expect((await put(user, id, gz(runStream(5)))).status).toBe(200);

    expect((await http(app).delete(`/v1/activities/${id}`).set('authorization', bearer(user))).status).toBe(204);
    expect((await download(user, id)).status).toBe(404);
    expect((await put(user, id, gz(runStream(5)))).status).toBe(404);
  });

  it("never reads or writes another user's stream", async () => {
    const owner = await newUser();
    const other = await newUser();
    const id = await newActivity(owner);
    await put(owner, id, gz(runStream(10)));
    expect((await download(other, id)).status).toBe(404);
    expect((await put(other, id, gz(runStream(20)))).status).toBe(404);
    expect(ActivityStreams.parse((await put(owner, id, gz(runStream(10)))).body).sampleCount).toBe(10);
    expect(await storage.download(STREAM_BUCKET, streamObjectPath(other.userId, id))).toBeUndefined();
  });

  it('exports the stream and removes it with the account', async () => {
    const user = await newUser();
    const id = await newActivity(user);
    await put(user, id, gz(runStream(30)));

    const { rows } = await admin.execute<{ id: string }>(
      sql`insert into app.data_exports (user_id) values (${user.userId}) returning id`,
    );
    const exportId = rows[0]!.id;
    await buildExport({ db: worker, storage }, { id: exportId, user_id: user.userId });
    const zip = unzipSync((await storage.download(EXPORT_BUCKET, exportObjectPath(user.userId, exportId)))!);
    expect(JSON.parse(gunzipSync(zip[`files/${STREAM_BUCKET}/${id}.json.gz`]!).toString()).time).toHaveLength(30);
    expect(JSON.parse(strFromU8(zip['data/activity_streams.json']!))).toMatchObject([{ activity_id: id }]);
    expect(JSON.parse(strFromU8(zip['data/activities.json']!))).toMatchObject([{ id }]);

    await admin.execute(sql`insert into app.account_deletions (user_id) values (${user.userId})`);
    // This user's purge only, so pending deletions of other suites stay theirs.
    await purgeAccount(
      {
        db: worker,
        deleteAuthUser: () => Promise.resolve(),
        deleteObjects: (userId) => deleteUserObjects(storage, userId),
        revokeAppleToken: () => Promise.resolve(),
      },
      user.userId,
    );
    expect(await storage.listObjects(STREAM_BUCKET, user.userId)).toEqual([]);
    const { rows: left } = await admin.execute(sql`select 1 from app.activities where user_id = ${user.userId}`);
    expect(left).toEqual([]);
  });

  it('removes the stream objects of purged tombstones, and keeps the tombstones without Storage', async () => {
    const user = await newUser();
    const id = await newActivity(user);
    await put(user, id, gz(runStream(10)));
    await http(app).delete(`/v1/activities/${id}`).set('authorization', bearer(user));
    // Past the retention window, written as the user (the stamp trigger).
    await admin.transaction(async (tx) => {
      await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: user.userId })}, true)`);
      await tx.execute(sql`update app.activities set deleted_at = now() - interval '91 days' where id = ${id}`);
    });
    const registry = new SyncRegistry(SYNC_ENTITIES);

    await expect(purgeUser(worker, registry, user.userId, removePurgedStreams(undefined))).rejects.toThrow();
    const kept = await admin.execute(sql`select 1 from app.activities where id = ${id}`);
    expect(kept.rows).toHaveLength(1);

    expect(await purgeUser(worker, registry, user.userId, removePurgedStreams(storage))).toMatchObject({
      tombstones: 1,
    });
    expect(await storage.download(STREAM_BUCKET, streamObjectPath(user.userId, id))).toBeUndefined();
    const gone = await admin.execute(sql`select 1 from app.activity_streams where activity_id = ${id}`);
    expect(gone.rows).toEqual([]);
  });
});
