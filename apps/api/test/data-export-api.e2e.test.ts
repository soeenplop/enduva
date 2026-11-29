// Data export endpoints (task 0.13c) against the LOCAL Supabase stack with Storage: request, status, one pending
// export per user, the download (only the user's own, only while ready), and its expiry.
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runExports } from '../src/data-export/build.js';
import { deleteUserObjects, supabaseStorage, type Storage } from '../src/storage/storage.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser, type Session } from './local-supabase.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: data export API e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const WORKER_URL = 'postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:54322/postgres';

/** Collects a binary response body (supertest buffers only text and JSON by default). */
const binary = (res: NodeJS.ReadableStream, done: (error: Error | null, body: unknown) => void): void => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

describe.skipIf(auth === undefined)('data export API (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let admin: Database;
  let worker: Database;
  let storage: Storage;
  const users: string[] = [];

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
    for (const userId of users) await deleteUserObjects(storage, userId).catch(() => undefined);
    await Promise.allSettled(users.map((userId) => deleteUser(auth!, userId)));
    await Promise.all([admin?.$client.end(), worker?.$client.end()]);
  });

  async function user(): Promise<Session> {
    const session = await newUser(auth!);
    users.push(session.userId);
    return session;
  }

  const bearer = (session: Session) => `Bearer ${session.accessToken}`;
  const status = (session: Session) => http(app).get('/v1/me/export').set('authorization', bearer(session));
  const request = (session: Session) => http(app).post('/v1/me/export').set('authorization', bearer(session));
  const download = (session: Session) => http(app).get('/v1/me/export/download').set('authorization', bearer(session));
  /** The ZIP, collected as bytes (supertest parses only text and JSON). */
  const downloadZip = (session: Session) =>
    download(session)
      .buffer(true)
      .parse(binary as never);
  const build = () => runExports({ db: worker, storage }, (error) => expect.fail(String(error)));

  it('requests an export, keeps one pending per user, and serves the ZIP to its owner only', async () => {
    const [owner, other] = [await user(), await user()];
    const none = await status(owner);
    expect(none.status).toBe(200);
    expect(none.headers['cache-control']).toBe('no-store');
    expect(none.body).toEqual({ status: 'none', requestedAt: null, expiresAt: null });

    const first = await request(owner);
    expect(first.status).toBe(202);
    expect(first.body).toMatchObject({ status: 'pending', expiresAt: null });
    // The rate limit: a second request while one is pending returns that one and starts nothing.
    const second = await request(owner);
    expect(second.status).toBe(202);
    expect(second.body).toEqual(first.body);
    const { rows } = await admin.execute<{ n: number }>(
      sql`select count(*)::int as n from app.data_exports where user_id = ${owner.userId}`,
    );
    expect(rows[0]!.n).toBe(1);
    expect((await download(owner)).body).toMatchObject({ status: 404, code: 'not_found' });

    await build();
    const ready = await status(owner);
    expect(ready.body).toMatchObject({ status: 'ready', requestedAt: first.body.requestedAt });
    const hours = (Date.parse(String(ready.body.expiresAt)) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);

    const zip = await downloadZip(owner);
    expect(zip.status).toBe(200);
    expect(zip.headers['content-type']).toBe('application/zip');
    expect(zip.headers['cache-control']).toBe('no-store');
    expect(zip.headers['content-disposition']).toMatch(/^attachment; filename="enduva-export-\d{4}-\d{2}-\d{2}\.zip"$/);
    const profiles = JSON.parse(Buffer.from(unzipSync(zip.body as Buffer)['data/profiles.json']!).toString()) as {
      user_id: string;
    }[];
    expect(profiles.map((row) => row.user_id)).toEqual([owner.userId]);

    // Another user sees and downloads only their own (none).
    expect((await status(other)).body).toMatchObject({ status: 'none' });
    expect((await download(other)).body).toMatchObject({ status: 404, code: 'not_found' });
  });

  it('stops serving an export once it expires, even before the worker removes it', async () => {
    const owner = await user();
    await request(owner);
    await build();
    expect((await downloadZip(owner)).status).toBe(200);

    await admin.execute(
      sql`update app.data_exports set expires_at = now() - interval '1 second' where user_id = ${owner.userId}`,
    );
    expect((await status(owner)).body).toMatchObject({ status: 'expired' });
    expect((await download(owner)).body).toMatchObject({ status: 404, code: 'not_found' });

    await build();
    expect((await status(owner)).body).toMatchObject({ status: 'expired' });
    expect(await storage.listObjects('exports', owner.userId)).toEqual([]);
    // A new export can be requested after that.
    expect((await request(owner)).body).toMatchObject({ status: 'pending' });
  });

  it('answers 503 storage_unavailable when Storage fails before the download starts', async () => {
    const owner = await user();
    await request(owner);
    await build();
    // Same database and Auth, but a Storage URL where nothing listens.
    const broken = await createTestApp(
      testEnv({
        DATABASE_URL: LOCAL_POOLER_URL,
        AUTH_ISSUER: auth!.issuer,
        SUPABASE_URL: 'http://127.0.0.1:1',
        SUPABASE_SECRET_KEY: 'unused',
      }),
    );
    try {
      const res = await http(broken).get('/v1/me/export/download').set('authorization', bearer(owner));
      expect(res.body).toMatchObject({ status: 503, code: 'storage_unavailable' });
    } finally {
      await broken.close();
    }
  });

  it('answers 401 without a token', async () => {
    for (const res of [
      await http(app).get('/v1/me/export'),
      await http(app).post('/v1/me/export'),
      await http(app).get('/v1/me/export/download'),
    ])
      expect(res.body).toMatchObject({ status: 401, code: 'unauthorized' });
  });
});
