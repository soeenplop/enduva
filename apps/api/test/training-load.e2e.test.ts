// Per-activity load on ingest (task 1.12b, ADR-0006) against the LOCAL Supabase stack: computed from the summary on a
// sync push and an edit, from the stream on its upload, with the thresholds valid on the activity's day.
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';

import { type ActivityData, consentVersions, SyncPushResponse } from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deleteUserObjects, type Storage, supabaseStorage } from '../src/storage/storage.js';
import { activityData, runStream } from './activity-fixtures.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: training load e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

describe.skipIf(auth === undefined)('training load on ingest (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let admin: Database;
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
        PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
      }),
    );
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    storage = supabaseStorage(supabaseUrl, auth.secretKey);
  });

  afterAll(async () => {
    await app?.close();
    for (const userId of created) await deleteUserObjects(storage, userId).catch(() => undefined);
    await Promise.allSettled(created.map((userId) => deleteUser(auth!, userId)));
    await admin?.$client.end();
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  async function newUser(): Promise<Session> {
    const session = await createUser(auth!);
    created.push(session.userId);
    const consent = { granted: true, consentVersion: consentVersions.health_data, source: 'ios' };
    const res = await http(app).put('/v1/me/consents/health_data').set('authorization', bearer(session)).send(consent);
    expect(res.status).toBe(200);
    return session;
  }
  async function pushActivity(user: Session, payload: ActivityData): Promise<string> {
    const id = randomUUID();
    const mutations = [{ mutationId: randomUUID(), entity: 'activity', entityId: id, op: 'upsert', payload }];
    const res = await http(app).post('/v1/sync/push').set('authorization', bearer(user)).send({ mutations });
    expect(SyncPushResponse.parse(res.body).results[0]!.status).toBe('applied');
    return id;
  }
  async function edit(user: Session, id: string, body: Partial<ActivityData>) {
    const detail = await http(app).get(`/v1/activities/${id}`).set('authorization', bearer(user));
    const res = await http(app)
      .patch(`/v1/activities/${id}`)
      .set('authorization', bearer(user))
      .set('if-match', detail.headers['etag'] as string)
      .send(body);
    expect(res.status).toBe(200);
  }
  /** Sets a user override, as the thresholds API (task 1.12b-2) will. */
  const override = (user: Session, validFrom: string, lthr: number, hrRest: number) =>
    admin.execute(
      sql`insert into app.user_thresholds (user_id, source, valid_from, lthr, hr_rest)
          values (${user.userId}, 'user', ${validFrom}, ${lthr}, ${hrRest})`,
    );
  const loadOf = async (id: string) =>
    (
      await admin.execute<{
        load: number | null;
        method: string | null;
        estimate: boolean;
        version: string;
        stream: boolean;
      }>(
        sql`select l.load_value as load, l.method, l.is_estimate as estimate, l.activity_version::text as version,
                   l.stream_revision is not null as stream
            from app.activity_load l where l.activity_id = ${id}`,
      )
    ).rows[0];

  it('computes the load from the summary on a push and recomputes it on an edit', async () => {
    const user = await newUser();
    // No thresholds and no birth date: only the session RPE gives a load (1 h at RPE 6: IF 0.875).
    const id = await pushActivity(user, activityData({ durationS: 3600, rpe: 6 }));
    const pushed = await loadOf(id);
    expect(pushed).toMatchObject({ method: 'srpe_if', estimate: false, version: '1', stream: false });
    expect(pushed!.load).toBeCloseTo(100 * 0.875 ** 2);

    await edit(user, id, { rpe: 8 });
    expect(await loadOf(id)).toMatchObject({ load: 100, method: 'srpe_if', version: '2' });

    // Without an RPE and a threshold, no method applies: "no load", not zero.
    await edit(user, id, { rpe: null });
    expect(await loadOf(id)).toMatchObject({ load: null, method: null, version: '3' });
  });

  it('computes the load from an uploaded stream with the thresholds valid on the activity’s day', async () => {
    const user = await newUser();
    await override(user, '2026-01-01', 150, 50);
    // From the 21st on, a higher LTHR: the run on the 20th still uses 150.
    await override(user, '2026-11-21', 170, 50);
    const id = await pushActivity(user, activityData({ startedAt: '2026-11-20T07:30:00.000Z', rpe: null }));
    expect(await loadOf(id)).toMatchObject({ method: 'hrtss', estimate: true, stream: false });

    const stream = gzipSync(JSON.stringify(runStream(1800)));
    const res = await http(app)
      .put(`/v1/activities/${id}/streams`)
      .set('authorization', bearer(user))
      .set('content-type', 'application/gzip')
      .send(stream);
    expect(res.status).toBe(200);
    const uploaded = await loadOf(id);
    expect(uploaded).toMatchObject({ method: 'hrtss', estimate: false, version: '1', stream: true });
    // Mean HR about 134.5 over half an hour at LTHR 150, rest 50: IF ≈ 0.85, about 36.
    expect(uploaded!.load).toBeGreaterThan(30);
    expect(uploaded!.load).toBeLessThan(42);

    // An edit without the stream at hand leaves the row behind its activity version, for the recompute job.
    await edit(user, id, { title: 'Renamed' });
    expect(await loadOf(id)).toEqual(uploaded);
  });

  it('takes the thresholds of the local day for a fixed-offset zone and the UTC day for an unknown one', async () => {
    const user = await newUser();
    await override(user, '2026-01-01', 150, 50);
    await override(user, '2026-11-21', 170, 50);
    // 20:00 UTC on the 20th is 01:30 on the 21st at +05:30; Apple writes that offset as `GMT+0530`.
    const run = (timeZone: string) => activityData({ startedAt: '2026-11-20T20:00:00.000Z', timeZone, rpe: null });
    const loads = [];
    for (const zone of ['GMT+0530', 'Asia/Kolkata', 'UTC', 'Mars/Olympus']) {
      loads.push((await loadOf(await pushActivity(user, run(zone))))!.load);
    }
    const [fixed, kolkata, utc, unknown] = loads;
    expect(fixed).toBe(kolkata);
    expect(unknown).toBe(utc);
    expect(fixed).not.toBe(utc);
  });
});
