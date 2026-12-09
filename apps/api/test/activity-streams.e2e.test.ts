// Activity streams (ADR-0003) against the LOCAL Supabase stack: upload and download through the API, the derived data
// in the detail, consent, cross-tenant denial, the data export, the account deletion and the tombstone purge.
import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gunzipSync, gzipSync } from 'node:zlib';

import {
  Activity,
  ActivityStreams,
  consentVersions,
  Problem,
  STREAM_MAX_UPLOAD_BYTES,
  SyncPushResponse,
} from '@enduva/contracts';
import { createDatabase, type Database, withUserTx } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { purgeAccount } from '../src/account-deletion/purge.js';
import {
  openCurrentStream,
  purgedStreamObjects,
  streamObjectPath,
  STREAM_BUCKET,
  STREAM_SWEEP_GRACE_MS,
  STREAM_UPLOAD_TX_TIMEOUT_MS,
  streamFolder,
  sweepStreams,
} from '../src/activities/streams.js';
import { buildExport } from '../src/data-export/build.js';
import { EXPORT_BUCKET, exportObjectPath } from '../src/data-export/inventory.js';
import { deleteUserObjects, type Storage, supabaseStorage } from '../src/storage/storage.js';
import { SYNC_ENTITIES, SyncRegistry } from '../src/sync/entity.js';
import { purgeSync, purgeUser } from '../src/sync/purge.js';
import { activityData, runStream } from './activity-fixtures.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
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
  let api: Database;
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
        // Consent changes are recorded in the privacy event log first (ADR-0007).
        PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
      }),
    );
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    worker = createDatabase({ connectionString: WORKER_URL, max: 2 });
    api = createDatabase({ connectionString: LOCAL_POOLER_URL, max: 2 });
    storage = supabaseStorage(supabaseUrl, auth.secretKey);
  });

  afterAll(async () => {
    await app?.close();
    for (const userId of created) await deleteUserObjects(storage, userId).catch(() => undefined);
    await Promise.allSettled(created.map((userId) => deleteUser(auth!, userId)));
    await Promise.all([admin?.$client.end(), worker?.$client.end(), api?.$client.end()]);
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

  /** Every object of the activity, current and leftover revisions. */
  const objectsOf = (user: Session, id: string) => storage.listObjects(STREAM_BUCKET, streamFolder(user.userId, id));
  const detailOf = (user: Session, id: string) =>
    http(app).get(`/v1/activities/${id}`).set('authorization', bearer(user));
  const downloaded = async (user: Session, id: string) =>
    JSON.parse(((await download(user, id)).body as Buffer).toString()) as { time: number[] };
  /** Moves a tombstone past the retention window, written as its user (the stamp trigger). */
  const age = (user: Session, id: string) =>
    admin.transaction(async (tx) => {
      await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: user.userId })}, true)`);
      await tx.execute(sql`update app.activities set deleted_at = now() - interval '91 days' where id = ${id}`);
    });
  const registry = new SyncRegistry(SYNC_ENTITIES);
  /** Runs the stream sweep as if the grace period had passed for every object written so far. */
  const sweepAfterGrace = () => sweepStreams(worker, storage, Date.now() + STREAM_SWEEP_GRACE_MS + 60_000);

  it('stores an uploaded stream, serves it back and shows its derived data in the detail', async () => {
    const user = await newUser();
    const id = await newActivity(user);
    const stream = runStream(1200);

    const res = await put(user, id, gz(stream));
    expect(res.status).toBe(200);
    const derived = ActivityStreams.parse(res.body);
    expect(derived).toMatchObject({ sampleCount: 1200, channels: ['lat', 'lng', 'distance', 'heartRate'] });
    expect(derived.splits).toHaveLength(4);

    const detail = Activity.parse((await detailOf(user, id)).body);
    expect(detail.streams).toEqual(derived);
    expect(detail.version).toBe(1);

    const got = await download(user, id);
    expect(got.status).toBe(200);
    expect(got.headers['content-encoding']).toBe('gzip');
    expect(got.headers['cache-control']).toBe('no-store');
    expect(JSON.parse((got.body as Buffer).toString())).toEqual(stream);

    // A re-import writes a new revision. The old object stays for the grace period: a download that read the old
    // revision just before the replacement committed still opens it. The sweep removes it afterwards.
    const [first] = await objectsOf(user, id);
    const shorter = runStream(60);
    expect(ActivityStreams.parse((await put(user, id, gz(shorter))).body).sampleCount).toBe(60);
    expect(await downloaded(user, id)).toEqual(shorter);
    expect(JSON.parse(gunzipSync((await storage.download(STREAM_BUCKET, first!))!).toString())).toEqual(stream);
    await sweepStreams(worker, storage);
    expect(await objectsOf(user, id)).toHaveLength(2);
    await sweepAfterGrace();
    const objects = await objectsOf(user, id);
    expect(objects).toHaveLength(1);
    expect(objects[0]).not.toBe(first);
    expect(await downloaded(user, id)).toEqual(shorter);
  });

  it('keeps the derived data and the full stream of concurrent replacements from the same upload', async () => {
    const user = await newUser();
    const id = await newActivity(user);
    const sizes = [40, 50, 60, 70];
    const results = await Promise.all(sizes.map((n) => put(user, id, gz(runStream(n)))));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    const detail = Activity.parse((await detailOf(user, id)).body);
    expect((await downloaded(user, id)).time).toHaveLength(detail.streams!.sampleCount);
    expect(await objectsOf(user, id)).toHaveLength(4);
    await sweepAfterGrace();
    expect(await objectsOf(user, id)).toHaveLength(1);
    expect((await downloaded(user, id)).time).toHaveLength(detail.streams!.sampleCount);
  });

  it('keys objects by the canonical id, whatever spelling the route had', async () => {
    const user = await newUser();
    const id = await newActivity(user);
    expect((await put(user, id.toUpperCase(), gz(runStream(20)))).status).toBe(200);
    expect((await put(user, id.toUpperCase(), gz(runStream(25)))).status).toBe(200);
    // Both revisions under the one lower-case folder; the sweep leaves the current one.
    expect(await objectsOf(user, id)).toHaveLength(2);
    await sweepAfterGrace();
    expect(await objectsOf(user, id)).toHaveLength(1);
    expect((await downloaded(user, id)).time).toHaveLength(25);
    expect((await downloaded(user, id.toUpperCase())).time).toHaveLength(25);
  });

  it('tags the detail with the activity version and the stream revision', async () => {
    const user = await newUser();
    const id = await newActivity(user);
    const before = (await detailOf(user, id)).headers['etag'] as string;
    await put(user, id, gz(runStream(10)));
    const after = (await detailOf(user, id)).headers['etag'] as string;
    expect(after).not.toBe(before);
    expect(after).toMatch(/^"1-/);
    const cached = await detailOf(user, id).set('if-none-match', before);
    expect(cached.status).toBe(200);
    expect((await detailOf(user, id).set('if-none-match', after)).status).toBe(304);

    // The stream replaced since the read: the old tag no longer matches.
    const patch = (tag: string) =>
      http(app)
        .patch(`/v1/activities/${id}`)
        .set('authorization', bearer(user))
        .set('if-match', tag)
        .send({ title: 'Edited' });
    expect((await patch(before)).status).toBe(412);
    const edited = await patch(after);
    expect(edited.status).toBe(200);
    expect(Activity.parse(edited.body).streams?.sampleCount).toBe(10);
    expect(edited.headers['etag']).toBe((await detailOf(user, id)).headers['etag']);
  });

  it('refuses invalid uploads, stream reads and uploads without consent and streams of deleted activities', async () => {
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
    expect((await download(user, id)).status).toBe(200);
    // Reading the stream is processing health data too: refused while the consent is withdrawn.
    await setConsent(user, false);
    const refused = await http(app).get(`/v1/activities/${id}/streams`).set('authorization', bearer(user));
    expect(refused.status).toBe(403);
    expect(Problem.parse(refused.body).code).toBe('consent_required');
    await setConsent(user, true);

    expect((await http(app).delete(`/v1/activities/${id}`).set('authorization', bearer(user))).status).toBe(204);
    expect((await download(user, id)).status).toBe(404);
    expect((await put(user, id, gz(runStream(5)))).status).toBe(404);
  });

  it('answers an oversized upload with a 413 problem, declared or chunked', async () => {
    const user = await newUser();
    const id = await newActivity(user);
    const declared = await put(user, id, Buffer.alloc(STREAM_MAX_UPLOAD_BYTES + 1));
    expect(declared.status).toBe(413);
    expect(Problem.parse(declared.body).code).toBe('payload_too_large');

    // Chunked, without a length: the server only learns the size while reading.
    const server = app.getHttpServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const answer = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = httpRequest(
          {
            host: '127.0.0.1',
            port,
            method: 'PUT',
            path: `/v1/activities/${id}/streams`,
            headers: { authorization: bearer(user), 'content-type': 'application/gzip' },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
          },
        );
        req.on('error', reject);
        const chunk = Buffer.alloc(1024 * 1024);
        for (let i = 0; i < 10; i++) req.write(chunk);
        req.end();
      });
      expect(answer.status).toBe(413);
      expect(Problem.parse(JSON.parse(answer.body)).code).toBe('payload_too_large');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("never reads or writes another user's stream", async () => {
    const owner = await newUser();
    const other = await newUser();
    const id = await newActivity(owner);
    await put(owner, id, gz(runStream(10)));
    expect((await download(other, id)).status).toBe(404);
    expect((await put(other, id, gz(runStream(20)))).status).toBe(404);
    expect((await downloaded(owner, id)).time).toHaveLength(10);
    expect(await objectsOf(other, id)).toEqual([]);
  });

  it('exports the stream and removes it with the account', async () => {
    const user = await newUser();
    const id = await newActivity(user);
    await put(user, id, gz(runStream(30)));
    const [object] = await objectsOf(user, id);

    const { rows } = await admin.execute<{ id: string }>(
      sql`insert into app.data_exports (user_id) values (${user.userId}) returning id`,
    );
    const exportId = rows[0]!.id;
    await buildExport({ db: worker, storage }, { id: exportId, user_id: user.userId });
    const zip = unzipSync((await storage.download(EXPORT_BUCKET, exportObjectPath(user.userId, exportId)))!);
    const file = `files/${STREAM_BUCKET}/${object!.slice(user.userId.length + 1)}`;
    expect(file).toMatch(new RegExp(`^files/${STREAM_BUCKET}/${id}/[0-9a-f-]{36}\\.json\\.gz$`));
    expect(JSON.parse(gunzipSync(zip[file]!).toString()).time).toHaveLength(30);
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

  it('removes the objects of purged tombstones after the commit, and sweeps what a failed removal left', async () => {
    const user = await newUser();
    const id = await newActivity(user);
    await put(user, id, gz(runStream(10)));
    await put(user, id, gz(runStream(12)));
    await http(app).delete(`/v1/activities/${id}`).set('authorization', bearer(user));
    await age(user, id);
    const { rows } = await admin.execute<{ version: string }>(sql`select version from app.activities where id = ${id}`);
    const version = Number(rows[0]!.version);

    // The removal fails after its first object: the tombstone is already gone for good, never restorable.
    const counts = await purgeUser(worker, registry, user.userId, {
      collect: purgedStreamObjects(storage).collect,
      remove: async (keys) => {
        await storage.remove(STREAM_BUCKET, [keys[0]!]);
        throw new Error('Storage failed half way');
      },
    }).catch((error: unknown) => error);
    expect(counts).toBeInstanceOf(Error);
    expect((await admin.execute(sql`select 1 from app.activities where id = ${id}`)).rows).toEqual([]);
    expect((await admin.execute(sql`select 1 from app.activity_streams where activity_id = ${id}`)).rows).toEqual([]);
    const restored = await http(app)
      .post('/v1/sync/push')
      .set('authorization', bearer(user))
      .send({
        mutations: [
          {
            mutationId: randomUUID(),
            entity: 'activity',
            entityId: id,
            op: 'restore',
            baseVersion: version,
            payload: activityData(),
          },
        ],
      });
    expect(SyncPushResponse.parse(restored.body).results).toMatchObject([{ status: 'gone' }]);
    expect((await detailOf(user, id)).status).toBe(404);

    // What is left has no row, and the sweep removes it once the grace period has passed.
    expect(await objectsOf(user, id)).toHaveLength(1);
    await sweepStreams(worker, storage);
    expect(await objectsOf(user, id)).toHaveLength(1);
    await sweepAfterGrace();
    expect(await objectsOf(user, id)).toEqual([]);
  });

  it('purges with Storage and removes the current object of the purged tombstone', async () => {
    const user = await newUser();
    const id = await newActivity(user);
    await put(user, id, gz(runStream(10)));
    await http(app).delete(`/v1/activities/${id}`).set('authorization', bearer(user));
    await age(user, id);
    expect(await purgeUser(worker, registry, user.userId, purgedStreamObjects(storage))).toMatchObject({
      tombstones: 1,
    });
    expect(await objectsOf(user, id)).toEqual([]);
  });

  it('keeps the current object of a tombstone and of a live activity through the sweep', async () => {
    const user = await newUser();
    const [live, deleted] = [await newActivity(user), await newActivity(user)];
    await put(user, live, gz(runStream(10)));
    await put(user, deleted, gz(runStream(10)));
    await http(app).delete(`/v1/activities/${deleted}`).set('authorization', bearer(user));
    await sweepAfterGrace();
    expect(await objectsOf(user, live)).toHaveLength(1);
    expect(await objectsOf(user, deleted)).toHaveLength(1);
  });

  it("purges the other users when one user's object removal fails", async () => {
    const failing = await newUser();
    const other = await newUser();
    const ids = [await newActivity(failing), await newActivity(other)];
    for (const [user, id] of [
      [failing, ids[0]!],
      [other, ids[1]!],
    ] as const) {
      await http(app).delete(`/v1/activities/${id}`).set('authorization', bearer(user));
      await age(user, id);
    }
    const errors: unknown[] = [];
    const counts = await purgeSync(worker, registry, {
      objects: {
        collect: async (tx, entity, purged) => {
          const keys = await purgedStreamObjects(storage).collect(tx, entity, purged);
          return purged.includes(ids[0]!) ? ['fail', ...keys] : keys;
        },
        remove: async (keys) => {
          if (keys[0] === 'fail') throw new Error('Storage down for this user');
          await storage.remove(STREAM_BUCKET, keys);
        },
      },
      onError: (error) => errors.push(error),
    });
    expect(counts.failed).toBe(1);
    expect(errors).toHaveLength(1);
    const left = await admin.execute(sql`select id from app.activities where id in (${ids[0]!}, ${ids[1]!})`);
    expect(left.rows).toEqual([]);
  });

  it('re-reads the current revision when the selected one is swept before the download opens it', async () => {
    const user = await newUser();
    const id = await newActivity(user);
    await put(user, id, gz(runStream(10)));
    const [old] = await objectsOf(user, id);
    // Storage that, on the first open, lets a replacement commit and the sweep remove the revision just selected.
    let raced = false;
    const racing = {
      ...storage,
      open: async (bucket: string, path: string) => {
        if (!raced) {
          raced = true;
          expect(path).toBe(old);
          expect((await put(user, id, gz(runStream(20)))).status).toBe(200);
          await storage.remove(STREAM_BUCKET, [old!]);
        }
        return storage.open(bucket, path);
      },
    };
    const body = await withUserTx(api, { sub: user.userId, role: 'authenticated' }, async (tx) => {
      const opened = await openCurrentStream(tx, racing, id);
      return opened === undefined ? undefined : Buffer.from(await new Response(opened).arrayBuffer());
    });
    expect(raced).toBe(true);
    expect(JSON.parse(gunzipSync(body!).toString()).time).toHaveLength(20);
  });

  it('keeps an object whose row may still commit for the whole grace period, which outlasts any upload', async () => {
    expect(STREAM_UPLOAD_TX_TIMEOUT_MS * 10).toBeLessThanOrEqual(STREAM_SWEEP_GRACE_MS);
    const user = await newUser();
    const id = await newActivity(user);
    // An upload whose transaction hasn't committed: the object exists, no row names it yet.
    const pending = streamObjectPath(user.userId, id, randomUUID());
    await storage.upload(STREAM_BUCKET, pending, gz(runStream(5)), 'application/gzip');
    await sweepStreams(worker, storage, Date.now() + STREAM_UPLOAD_TX_TIMEOUT_MS + 60_000);
    expect(await objectsOf(user, id)).toEqual([pending]);
    await sweepAfterGrace();
    expect(await objectsOf(user, id)).toEqual([]);
  });

  it("removes only the purged row's own objects, never those of a new activity with the same id", async () => {
    const user = await newUser();
    const id = await newActivity(user);
    await put(user, id, gz(runStream(10)));
    const [old] = await objectsOf(user, id);
    await http(app).delete(`/v1/activities/${id}`).set('authorization', bearer(user));
    await age(user, id);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let entered!: () => void;
    const inRemove = new Promise<void>((resolve) => (entered = resolve));
    const objects = purgedStreamObjects(storage);
    const purging = purgeUser(worker, registry, user.userId, {
      collect: objects.collect,
      remove: async (keys) => {
        entered();
        await gate;
        await objects.remove(keys);
      },
    });
    await inRemove;
    // The purge has committed; the same id is created again and gets a stream before the old objects are removed.
    const mutations = [
      { mutationId: randomUUID(), entity: 'activity', entityId: id, op: 'upsert', payload: activityData() },
    ];
    const created = await http(app).post('/v1/sync/push').set('authorization', bearer(user)).send({ mutations });
    expect(SyncPushResponse.parse(created.body).results).toMatchObject([{ status: 'applied', version: 1 }]);
    expect((await put(user, id, gz(runStream(30)))).status).toBe(200);
    release();
    await purging;

    const left = await objectsOf(user, id);
    expect(left).toHaveLength(1);
    expect(left[0]).not.toBe(old);
    expect((await downloaded(user, id)).time).toHaveLength(30);
  });

  it('opens the same revision once more when Storage misses it the first time', async () => {
    const user = await newUser();
    const id = await newActivity(user);
    await put(user, id, gz(runStream(15)));
    const opened: string[] = [];
    const flaky = {
      ...storage,
      open: async (bucket: string, path: string) => {
        opened.push(path);
        return opened.length === 1 ? undefined : storage.open(bucket, path);
      },
    };
    const body = await withUserTx(api, { sub: user.userId, role: 'authenticated' }, async (tx) => {
      const stream = await openCurrentStream(tx, flaky, id);
      return stream === undefined ? undefined : Buffer.from(await new Response(stream).arrayBuffer());
    });
    expect(opened).toHaveLength(2);
    expect(opened[1]).toBe(opened[0]);
    expect(JSON.parse(gunzipSync(body!).toString()).time).toHaveLength(15);
  });
});
