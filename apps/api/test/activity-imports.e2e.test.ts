// File import endpoints (task 1.4a) against the LOCAL Supabase stack with Storage: consent, the signed upload into the
// private `activity-files` bucket, submit with its job enqueued in the same transaction, idempotency, the limits and
// cross-tenant denial.
import { readFileSync } from 'node:fs';

import { ActivityImport, ActivityImportUpload, consentVersions, Problem } from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deleteUserObjects, supabaseStorage, type Storage } from '../src/storage/storage.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: activity import e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const fit = readFileSync(new URL('fixtures/activity-import/coros-pace-trail-run.fit', import.meta.url));

describe.skipIf(auth === undefined)('activity imports API (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let admin: Database;
  let storage: Storage;
  let supabaseUrl: string;
  const users: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    supabaseUrl = auth.issuer.replace(/\/auth\/v1$/, '');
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
    storage = supabaseStorage(supabaseUrl, auth.secretKey);
  });

  afterAll(async () => {
    await app?.close();
    for (const userId of users) {
      await admin?.execute(sql`delete from pgboss.job where data ->> 'userId' = ${userId}`).catch(() => undefined);
      await deleteUserObjects(storage, userId).catch(() => undefined);
    }
    await Promise.allSettled(users.map((userId) => deleteUser(auth!, userId)));
    await admin?.$client.end();
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  async function setConsent(user: Session, granted: boolean) {
    const body = granted
      ? { granted, consentVersion: consentVersions.health_data, source: 'web' }
      : { granted, source: 'web' };
    const res = await http(app).put('/v1/me/consents/health_data').set('authorization', bearer(user)).send(body);
    expect(res.status).toBe(200);
  }
  async function newUser(consent = true): Promise<Session> {
    const session = await createUser(auth!);
    users.push(session.userId);
    if (consent) await setConsent(session, true);
    return session;
  }
  const create = (user: Session, body: unknown = { timeZone: 'Europe/Berlin' }) =>
    http(app)
      .post('/v1/activity-imports')
      .set('authorization', bearer(user))
      .send(body as object);
  const submit = (user: Session, id: string) =>
    http(app).post(`/v1/activity-imports/${id}/submit`).set('authorization', bearer(user));
  const cancel = (user: Session, id: string) =>
    http(app).post(`/v1/activity-imports/${id}/cancel`).set('authorization', bearer(user));
  const get = (user: Session, id: string) =>
    http(app).get(`/v1/activity-imports/${id}`).set('authorization', bearer(user));
  const put = (url: string, body: Uint8Array) =>
    fetch(url, { method: 'PUT', body, headers: { 'content-type': 'application/octet-stream' } });
  const jobs = async (importId: string) =>
    (
      await admin.execute<{ data: { userId: string; importId: string }; state: string }>(
        sql`select data, state from pgboss.job where name = 'activity-import' and data ->> 'importId' = ${importId}`,
      )
    ).rows;

  it('creates an import, takes the upload through the signed URL and queues it with its job', async () => {
    const user = await newUser();
    const created = await create(user);
    expect(created.status).toBe(201);
    const { import: started, upload } = ActivityImportUpload.parse(created.body);
    expect(started).toMatchObject({ status: 'awaiting_upload', format: null, error: null, activityId: null });
    expect(upload.maxBytes).toBe(16 * 1024 * 1024);
    expect(upload.url.startsWith(`${supabaseUrl}/storage/v1/object/upload/sign/activity-files/`)).toBe(true);

    expect((await put(upload.url, fit)).status).toBe(200);
    // Single use, never replacing the file.
    expect((await put(upload.url, fit)).ok).toBe(false);
    const path = `${user.userId}/${started.id}`;
    expect(await storage.download('activity-files', path)).toEqual(new Uint8Array(fit));
    // The bucket is private: the user's own token reads nothing.
    const direct = await fetch(`${supabaseUrl}/storage/v1/object/activity-files/${path}`, {
      headers: { authorization: bearer(user), apikey: auth!.publishableKey },
    });
    expect(direct.ok).toBe(false);

    const submitted = await submit(user, started.id);
    expect(submitted.status).toBe(202);
    expect(ActivityImport.parse(submitted.body)).toMatchObject({ id: started.id, status: 'queued' });
    expect(await jobs(started.id)).toEqual([{ data: { userId: user.userId, importId: started.id }, state: 'created' }]);
    // Submitting again changes nothing and enqueues no second job.
    expect((await submit(user, started.id)).body).toMatchObject({ status: 'queued' });
    expect(await jobs(started.id)).toHaveLength(1);

    const listed = await http(app).get('/v1/activity-imports').set('authorization', bearer(user));
    expect(listed.body.items.map((i: { id: string }) => i.id)).toEqual([started.id]);
  });

  it('needs the health-data consent to create and submit, not to read', async () => {
    const user = await newUser();
    const { import: started } = ActivityImportUpload.parse((await create(user)).body);
    await setConsent(user, false);
    for (const res of [await create(user), await submit(user, started.id)]) {
      expect(res.status).toBe(403);
      expect(Problem.parse(res.body).code).toBe('consent_required');
    }
    expect((await get(user, started.id)).status).toBe(200);
    expect(await jobs(started.id)).toEqual([]);
  });

  it('cancels unparsed imports and removes their files when the consent is withdrawn', async () => {
    const user = await newUser();
    const uploaded = ActivityImportUpload.parse((await create(user)).body);
    expect((await put(uploaded.upload.url, fit)).status).toBe(200);
    const pending = ActivityImportUpload.parse((await create(user)).body).import;
    const queued = ActivityImportUpload.parse((await create(user)).body);
    expect((await put(queued.upload.url, fit)).status).toBe(200);
    expect((await submit(user, queued.import.id)).status).toBe(202);

    // One the worker has claimed but not started: the withdrawal cancels it too, and its job then stops.
    const claimed = ActivityImportUpload.parse((await create(user)).body);
    expect((await put(claimed.upload.url, fit)).status).toBe(200);
    await submit(user, claimed.import.id);
    await admin.execute(sql`update app.activity_imports set status = 'parsing' where id = ${claimed.import.id}`);

    await setConsent(user, false);
    for (const id of [uploaded.import.id, pending.id, queued.import.id, claimed.import.id])
      expect(ActivityImport.parse((await get(user, id)).body)).toMatchObject({
        status: 'failed',
        error: 'consent_required',
      });
    expect(await storage.listObjects('activity-files', user.userId)).toEqual([]);
    // Submitting after the withdrawal is refused; granting again doesn't revive a cancelled import.
    expect((await submit(user, pending.id)).status).toBe(403);
    await setConsent(user, true);
    expect((await submit(user, pending.id)).body).toMatchObject({ status: 'failed' });
  });

  it("hides other users' imports", async () => {
    const owner = await newUser();
    const other = await newUser();
    const { import: started } = ActivityImportUpload.parse((await create(owner)).body);
    expect((await get(other, started.id)).status).toBe(404);
    expect((await submit(other, started.id)).status).toBe(404);
    expect((await cancel(other, started.id)).status).toBe(404);
    expect(await jobs(started.id)).toEqual([]);
    expect((await get(owner, started.id)).body).toMatchObject({ status: 'awaiting_upload' });
  });

  it('cancels an unsubmitted import, removes its uploaded file, releases its slot and stays idempotent', async () => {
    const user = await newUser();
    const uploaded = ActivityImportUpload.parse((await create(user)).body);
    expect((await put(uploaded.upload.url, fit)).status).toBe(200);
    expect(await storage.listObjects('activity-files', user.userId)).toEqual([`${user.userId}/${uploaded.import.id}`]);

    const first = await cancel(user, uploaded.import.id);
    expect(first.status).toBe(200);
    expect(ActivityImport.parse(first.body)).toMatchObject({
      id: uploaded.import.id,
      status: 'failed',
      error: 'cancelled',
    });
    expect(await storage.listObjects('activity-files', user.userId)).toEqual([]);
    // Idempotent, and a later submit never queues a cancelled import.
    expect((await cancel(user, uploaded.import.id)).body).toMatchObject({ status: 'failed', error: 'cancelled' });
    expect((await submit(user, uploaded.import.id)).body).toMatchObject({ status: 'failed', error: 'cancelled' });
    expect(await jobs(uploaded.import.id)).toEqual([]);

    // Cancelling an already-queued import leaves it queued and keeps its file.
    const queued = ActivityImportUpload.parse((await create(user)).body);
    expect((await put(queued.upload.url, fit)).status).toBe(200);
    expect((await submit(user, queued.import.id)).status).toBe(202);
    const untouched = await cancel(user, queued.import.id);
    expect(untouched.status).toBe(200);
    expect(ActivityImport.parse(untouched.body)).toMatchObject({ id: queued.import.id, status: 'queued' });
    expect(await storage.listObjects('activity-files', user.userId)).toEqual([`${user.userId}/${queued.import.id}`]);

    // Filling the remaining 19 slots hits 429; cancelling one awaiting_upload frees its slot immediately.
    let lastId = '';
    for (let i = 1; i < 20; i++) {
      const res = await create(user);
      expect(res.status).toBe(201);
      lastId = ActivityImportUpload.parse(res.body).import.id;
    }
    expect((await create(user)).status).toBe(429);
    expect((await cancel(user, lastId)).status).toBe(200);
    const replacement = await create(user);
    expect(replacement.status).toBe(201);
    const replacementId = ActivityImportUpload.parse(replacement.body).import.id;

    // Cancelling also works without health-data consent, and an unknown ID returns 404.
    await setConsent(user, false);
    expect((await cancel(user, '00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await cancel(user, replacementId)).status).toBe(200);
  });

  it('refuses unknown time zones, oversized files and too many unfinished imports', async () => {
    const user = await newUser();
    for (const body of [{ timeZone: 'Mars/Olympus' }, {}, { timeZone: 'UTC', extra: 1 }])
      expect((await create(user, body)).status).toBe(400);

    const { upload } = ActivityImportUpload.parse((await create(user)).body);
    expect((await put(upload.url, new Uint8Array(upload.maxBytes + 1))).ok).toBe(false);

    for (let i = 1; i < 20; i++) expect((await create(user)).status).toBe(201);
    const refused = await create(user);
    expect(refused.status).toBe(429);
    expect(Problem.parse(refused.body).code).toBe('rate_limited');

    // Past their submit deadline (upload URL lifetime + 15 min), abandoned imports hold no slot.
    await admin.execute(sql`update app.activity_imports set created_at = now() - interval '2 hours 16 minutes'
                            where user_id = ${user.userId}`);
    expect((await create(user)).status).toBe(201);
  });

  it('accepts a submit until the deadline and fails the import after it', async () => {
    const user = await newUser();
    const late = ActivityImportUpload.parse((await create(user)).body);
    const onTime = ActivityImportUpload.parse((await create(user)).body);
    for (const { upload } of [late, onTime]) expect((await put(upload.url, fit)).status).toBe(200);
    // Uploaded just before the URL expired, submitted within the 15 minute margin.
    await admin.execute(sql`update app.activity_imports set created_at = now() - interval '2 hours 10 minutes'
                            where id = ${onTime.import.id}`);
    await admin.execute(sql`update app.activity_imports set created_at = now() - interval '2 hours 16 minutes'
                            where id = ${late.import.id}`);
    expect((await submit(user, onTime.import.id)).body).toMatchObject({ status: 'queued' });
    expect((await submit(user, late.import.id)).body).toMatchObject({ status: 'failed', error: 'upload_missing' });
    expect(await jobs(late.import.id)).toEqual([]);
  });
});
