// The `activity-import` job (task 1.4a) against the LOCAL Supabase stack with Storage: the Garmin, Wahoo and COROS
// FIT fixtures and the GPX and TCX ones go through upload, submit and the job and become activities with streams;
// duplicates, bad files, missing uploads and a withdrawn consent end as the right status; retention removes rows and
// files.
import { readFileSync } from 'node:fs';

import { Activity, ActivityImport, ActivityImportUpload, consentVersions } from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { IMPORT_BUCKET } from '../src/activity-import/activity-imports.controller.js';
import {
  cleanUpImports,
  IMPORT_QUEUE,
  IMPORT_SWEEP_GRACE_MS,
  type ImportDeps,
  markFailed,
  purgedImportFiles,
  runImport,
} from '../src/activity-import/job.js';
import { parseActivityFile } from '../src/activity-import/parse.js';
import { deleteUserObjects, supabaseStorage, type Storage } from '../src/storage/storage.js';
import { SYNC_ENTITIES, SyncRegistry } from '../src/sync/entity.js';
import { purgeUser } from '../src/sync/purge.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: activity import job e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const WORKER_URL = 'postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:54322/postgres';
/** A pg-boss client like the worker's: every connection switches to `enduva_worker` (src/worker.ts). */
function workerBoss(db: Database): PgBoss {
  const switched = new WeakSet<object>();
  return new PgBoss({
    db: {
      async executeSql(text: string, values?: unknown[]) {
        const client = await db.$client.connect();
        try {
          if (!switched.has(client)) {
            await client.query('set role enduva_worker');
            switched.add(client);
          }
          return await client.query(text, values);
        } finally {
          client.release();
        }
      },
    },
    migrate: false,
    createSchema: false,
    schedule: false,
    supervise: false,
  });
}

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`fixtures/activity-import/${name}`, import.meta.url)));

describe.skipIf(auth === undefined)('activity import job (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let admin: Database;
  let worker: Database;
  let storage: Storage;
  let deps: ImportDeps;
  const users: string[] = [];
  const registry = new SyncRegistry(SYNC_ENTITIES);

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
    storage = supabaseStorage(supabaseUrl, auth.secretKey);
    // The parser itself, without the thread (covered by activity-import-thread.test.ts).
    deps = { db: worker, storage, registry, parse: parseActivityFile };
  });

  afterAll(async () => {
    await app?.close();
    for (const userId of users) {
      await admin?.execute(sql`delete from pgboss.job where data ->> 'userId' = ${userId}`).catch(() => undefined);
      await deleteUserObjects(storage, userId).catch(() => undefined);
    }
    await Promise.allSettled(users.map((userId) => deleteUser(auth!, userId)));
    await Promise.all([admin?.$client.end(), worker?.$client.end()]);
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  async function setConsent(user: Session, granted: boolean) {
    const body = granted
      ? { granted, consentVersion: consentVersions.health_data, source: 'web' }
      : { granted, source: 'web' };
    expect(
      (await http(app).put('/v1/me/consents/health_data').set('authorization', bearer(user)).send(body)).status,
    ).toBe(200);
  }
  async function newUser(): Promise<Session> {
    const session = await createUser(auth!);
    users.push(session.userId);
    await setConsent(session, true);
    return session;
  }
  /** Creates, uploads (unless `file` is undefined) and submits an import, as the upload UI does. */
  async function submitted(user: Session, file: Uint8Array | undefined): Promise<string> {
    const created = await http(app)
      .post('/v1/activity-imports')
      .set('authorization', bearer(user))
      .send({ timeZone: 'Europe/Berlin' });
    const { import: started, upload } = ActivityImportUpload.parse(created.body);
    if (file !== undefined) expect((await fetch(upload.url, { method: 'PUT', body: file })).status).toBe(200);
    expect(
      (await http(app).post(`/v1/activity-imports/${started.id}/submit`).set('authorization', bearer(user))).status,
    ).toBe(202);
    return started.id;
  }
  const statusOf = async (user: Session, id: string) =>
    ActivityImport.parse((await http(app).get(`/v1/activity-imports/${id}`).set('authorization', bearer(user))).body);
  const activityOf = async (user: Session, id: string) =>
    Activity.parse((await http(app).get(`/v1/activities/${id}`).set('authorization', bearer(user))).body);
  /** Imports one file to the end: upload, submit, the job. */
  async function imported(user: Session, file: Uint8Array | undefined) {
    const importId = await submitted(user, file);
    const outcome = await runImport(deps, { userId: user.userId, importId });
    return { importId, outcome, status: await statusOf(user, importId) };
  }

  it.each([
    ['garmin-forerunner-run.fit', { sport: 'run', source: 'fit', device: 'Garmin Forerunner', distanceM: 4985.3 }, 5],
    ['wahoo-elemnt-ride.fit', { sport: 'ride', subType: 'road', source: 'fit', movingTimeS: 1110 }, 1],
    ['coros-pace-trail-run.fit', { sport: 'run', subType: 'trail', source: 'fit', device: 'COROS' }, 2],
    ['hike.gpx', { sport: 'hike', source: 'gpx', title: 'Evening hike & view' }, 0],
    ['run.tcx', { sport: 'run', source: 'tcx', distanceM: 1814.1 }, 2],
  ] as const)('imports %s as an activity with its stream', async (name, expected, laps) => {
    const user = await newUser();
    const { importId, outcome, status } = await imported(user, fixture(name));
    expect(outcome).toBe('done');
    expect(status).toMatchObject({ status: 'done', error: null, duplicate: false, activityId: importId });
    expect(status.format).toBe(expected.source);
    const activity = await activityOf(user, importId);
    expect(activity).toMatchObject({ ...expected, timeZone: 'Europe/Berlin' });
    expect(new Date(activity.startedAt).toISOString()).toBe('2026-06-01T06:00:00.000Z');
    expect(activity.laps).toHaveLength(laps);
    expect(activity.streams?.sampleCount).toBeGreaterThan(400);
    // The worker computes the load from the stream it wrote (task 1.12b); the fixtures carry no RPE and the user no
    // thresholds, so no method applies yet.
    const load = await admin.execute(
      sql`select stream_revision is not null as from_stream from app.activity_load where activity_id = ${importId}`,
    );
    expect(load.rows).toEqual([{ from_stream: true }]);
    expect(activity.streams?.routePolyline).not.toBeNull();
    // A retried job finds the import finished and changes nothing.
    expect(await runImport(deps, { userId: user.userId, importId })).toBe('skipped');
  });

  it('records a second copy of a file as a duplicate of the first, and of a deleted one as deleted_duplicate', async () => {
    const user = await newUser();
    const file = fixture('coros-pace-trail-run.fit');
    const first = await imported(user, file);
    const second = await imported(user, file);
    expect(second.outcome).toBe('duplicate');
    expect(second.status).toMatchObject({ status: 'done', duplicate: true, activityId: first.importId });

    expect((await http(app).delete(`/v1/activities/${first.importId}`).set('authorization', bearer(user))).status).toBe(
      204,
    );
    const third = await imported(user, file);
    expect(third.status).toMatchObject({ status: 'failed', error: 'deleted_duplicate', activityId: null });
  });

  it('fails bad files, missing uploads and imports whose consent was withdrawn, creating nothing', async () => {
    const user = await newUser();
    const corrupt = fixture('garmin-forerunner-run.fit');
    corrupt[600] = corrupt[600]! ^ 0xff;
    expect((await imported(user, corrupt)).status).toMatchObject({ status: 'failed', error: 'invalid_file' });
    expect((await imported(user, undefined)).status).toMatchObject({ status: 'failed', error: 'upload_missing' });

    const queued = await submitted(user, fixture('wahoo-elemnt-ride.fit'));
    await setConsent(user, false);
    expect(await runImport(deps, { userId: user.userId, importId: queued })).toBe('consent_required');
    expect(await statusOf(user, queued)).toMatchObject({ status: 'failed', error: 'consent_required' });
    const { rows } = await admin.execute(sql`select 1 from app.activities where user_id = ${user.userId}`);
    expect(rows).toEqual([]);
  });

  it('deletes imports past retention with their files, and the files of purged activities', async () => {
    const user = await newUser();
    const failed = (await imported(user, fixture('run.tcx').slice(0, 200))).importId;
    const kept = (await imported(user, fixture('hike.gpx'))).importId;
    await admin.execute(sql`update app.activity_imports set created_at = now() - interval '31 days'
                            where user_id = ${user.userId}`);
    const later = Date.now() + IMPORT_SWEEP_GRACE_MS + 60_000;
    const { imports } = await cleanUpImports(worker, storage, later);
    expect(imports).toBeGreaterThanOrEqual(1);
    expect((await statusOf(user, kept)).status).toBe('done');
    expect((await http(app).get(`/v1/activity-imports/${failed}`).set('authorization', bearer(user))).status).toBe(404);
    expect(await storage.listObjects(IMPORT_BUCKET, user.userId)).toEqual([`${user.userId}/${kept}`]);

    // Purging the activity's tombstone takes its import and, after the commit, its file.
    await http(app).delete(`/v1/activities/${kept}`).set('authorization', bearer(user));
    await admin.transaction(async (tx) => {
      await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: user.userId })}, true)`);
      await tx.execute(sql`update app.activities set deleted_at = now() - interval '91 days' where id = ${kept}`);
    });
    await purgeUser(worker, registry, user.userId, purgedImportFiles(storage));
    expect(await storage.listObjects(IMPORT_BUCKET, user.userId)).toEqual([]);
    expect((await http(app).get('/v1/activity-imports').set('authorization', bearer(user))).body.items).toEqual([]);
  });

  it('holds the consent through download and parse: a withdrawal during the parse waits for the import', async () => {
    const user = await newUser();
    const importId = await submitted(user, fixture('coros-pace-trail-run.fit'));
    let withdrawal: Promise<unknown> | undefined;
    let withdrawn = false;
    const outcome = await runImport(
      {
        ...deps,
        parse: async (bytes, options) => {
          withdrawal = http(app)
            .put('/v1/me/consents/health_data')
            .set('authorization', bearer(user))
            .send({ granted: false, source: 'web' })
            .then(() => (withdrawn = true));
          await new Promise((resolve) => setTimeout(resolve, 500));
          // The withdrawal is blocked on the consent row the import holds.
          expect(withdrawn).toBe(false);
          return parseActivityFile(bytes, options);
        },
      },
      { userId: user.userId, importId },
    );
    expect(outcome).toBe('done');
    await withdrawal;
    expect(withdrawn).toBe(true);
    // The import ended before the withdrawal took effect; it stays done.
    expect((await statusOf(user, importId)).status).toBe('done');
  });

  it('never rewrites a finished import: a retry after a withdrawal leaves `done` as it is', async () => {
    const user = await newUser();
    const { importId, status } = await imported(user, fixture('wahoo-elemnt-ride.fit'));
    expect(status.status).toBe('done');
    await setConsent(user, false);
    await runImport(deps, { userId: user.userId, importId });
    await markFailed(worker, { userId: user.userId, importId }, 'internal_error');
    expect(await statusOf(user, importId)).toMatchObject({ status: 'done', error: null, activityId: importId });
  });

  it('reconciles imports that can no longer finish, and removes files that arrive for cancelled imports', async () => {
    const user = await newUser();
    // A queued import whose job pg-boss gave up on.
    const stuck = await submitted(user, fixture('run.tcx'));
    await admin.execute(sql`update pgboss.job set state = 'failed' where data ->> 'importId' = ${stuck}`);
    // An import whose upload URL expired without a file.
    const created = await http(app)
      .post('/v1/activity-imports')
      .set('authorization', bearer(user))
      .send({ timeZone: 'UTC' });
    const abandoned = ActivityImportUpload.parse(created.body).import.id;
    await admin.transaction(async (tx) => {
      await tx.execute(sql`alter table app.activity_imports disable trigger set_updated_at`);
      await tx.execute(
        sql`update app.activity_imports set updated_at = now() - interval '11 minutes',
              created_at = now() - interval '2 hours 31 minutes' where user_id = ${user.userId}`,
      );
      await tx.execute(sql`alter table app.activity_imports enable trigger set_updated_at`);
    });
    const later = Date.now() + IMPORT_SWEEP_GRACE_MS + 60_000;
    expect((await cleanUpImports(worker, storage, later)).reconciled).toBeGreaterThanOrEqual(2);
    expect(await statusOf(user, stuck)).toMatchObject({ status: 'failed', error: 'internal_error' });
    expect(await statusOf(user, abandoned)).toMatchObject({ status: 'failed', error: 'upload_missing' });

    // An uploaded import inside the submit margin is left alone, its file kept, and can still be submitted.
    const delayed = ActivityImportUpload.parse(
      (await http(app).post('/v1/activity-imports').set('authorization', bearer(user)).send({ timeZone: 'UTC' })).body,
    );
    expect((await fetch(delayed.upload.url, { method: 'PUT', body: fixture('run.tcx') })).status).toBe(200);
    await admin.execute(sql`update app.activity_imports set created_at = now() - interval '2 hours 14 minutes'
                            where id = ${delayed.import.id}`);
    await cleanUpImports(worker, storage, later);
    expect((await statusOf(user, delayed.import.id)).status).toBe('awaiting_upload');
    expect(await storage.listObjects(IMPORT_BUCKET, user.userId)).toContain(`${user.userId}/${delayed.import.id}`);
    expect(
      (await http(app).post(`/v1/activity-imports/${delayed.import.id}/submit`).set('authorization', bearer(user)))
        .body,
    ).toMatchObject({ status: 'queued' });

    // A file that arrives through an old URL after the withdrawal cancelled its import is never parsed and is removed.
    const late = ActivityImportUpload.parse(
      (await http(app).post('/v1/activity-imports').set('authorization', bearer(user)).send({ timeZone: 'UTC' })).body,
    );
    await setConsent(user, false);
    expect((await fetch(late.upload.url, { method: 'PUT', body: fixture('hike.gpx') })).status).toBe(200);
    expect(await statusOf(user, late.import.id)).toMatchObject({ status: 'failed', error: 'consent_required' });
    await cleanUpImports(worker, storage, later);
    expect(await storage.listObjects(IMPORT_BUCKET, user.userId)).toEqual([]);
  });

  it('lets pg-boss claim and settle the job a submit inserted', async () => {
    const user = await newUser();
    const importId = await submitted(user, fixture('coros-pace-trail-run.fit'));
    const boss = workerBoss(worker);
    await boss.start();
    try {
      let job: { id: string; data: { importId: string; userId: string } } | undefined;
      for (let i = 0; i < 20 && job === undefined; i++) {
        const fetched = await boss.fetch<{ importId: string; userId: string }>(IMPORT_QUEUE, { batchSize: 50 });
        job = fetched.find((candidate) => candidate.data.importId === importId);
      }
      expect(job?.data).toEqual({ userId: user.userId, importId });
      expect(await runImport(deps, job!.data)).toBe('done');
      await boss.complete(IMPORT_QUEUE, job!.id);
      const { rows } = await admin.execute<{ state: string }>(
        sql`select state from pgboss.job where data ->> 'importId' = ${importId}`,
      );
      expect(rows).toEqual([{ state: 'completed' }]);
    } finally {
      await boss.stop({ graceful: false });
    }
  });
});
