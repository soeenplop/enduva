// Training load (task 1.12b, ADR-0006) against the LOCAL Supabase stack: the per-activity load, computed from the
// summary on a sync push and an edit and from the stream on its upload with the thresholds valid on the activity's
// day, and the recompute job, which refreshes stale loads and the daily CTL/ATL/TSB series.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

import { type ActivityData, consentVersions, SyncPushResponse } from '@enduva/contracts';
import { createDatabase, type Database, withWorkerTx } from '@enduva/db';
import { dailyLoadSeries } from '@enduva/domain';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { type SQL, sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { STREAM_BUCKET, streamObjectPath } from '../src/activities/streams.js';
import { deleteUserObjects, type Storage, supabaseStorage } from '../src/storage/storage.js';
import { refreshActivityLoad } from '../src/training-load/activity-load.js';
import { type MissingStream, recomputeConsentedUserLoad } from '../src/training-load/recompute.js';
import { activityData, runStream } from './activity-fixtures.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: training load e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const WORKER_URL = 'postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:54322/postgres';

/** The day `days` before today (UTC), at noon UTC, which is the same local day in Europe/Berlin. */
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const noonOf = (date: string) => `${date}T12:00:00.000Z`;
/** The backfill statement of the series migration. */
const BACKFILL = readFileSync(
  new URL('../../../supabase/migrations/20261203111529_training_load_series_security.sql', import.meta.url),
  'utf8',
).match(/insert into app\.training_load_recompute[\s\S]*?;/)![0];

describe.skipIf(auth === undefined)('training load on ingest (e2e, local Supabase)', () => {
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
        PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
      }),
    );
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    worker = createDatabase({ connectionString: WORKER_URL, max: 3 });
    storage = supabaseStorage(supabaseUrl, auth.secretKey);
  });

  afterAll(async () => {
    await app?.close();
    for (const userId of created) await deleteUserObjects(storage, userId).catch(() => undefined);
    await Promise.allSettled(created.map((userId) => deleteUser(auth!, userId)));
    await Promise.all([admin?.$client.end(), worker?.$client.end()]);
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
  /** Sets a user override through the thresholds API. */
  async function override(user: Session, validFrom: string, lthr: number, hrRest: number) {
    const res = await http(app)
      .put(`/v1/me/thresholds/${validFrom}`)
      .set('authorization', bearer(user))
      .send({ lthr, hrRest });
    expect(res.status).toBe(200);
  }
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

  const recompute = (user: Session) => recomputeConsentedUserLoad(worker, storage, user.userId);
  const seriesOf = async (user: Session) =>
    (
      await admin.execute<{ date: string; load: number; ctl: number; atl: number; tsb: number }>(
        sql`select date::text, load, ctl, atl, tsb from app.daily_training_load
            where user_id = ${user.userId} order by date`,
      )
    ).rows;
  const pending = async (user: Session) =>
    (await admin.execute(sql`select from app.training_load_recompute where user_id = ${user.userId}`)).rows.length;
  /** 1 h at RPE 8: load 100 (srpe_if, the user has no thresholds). */
  const session = (date: string) => activityData({ startedAt: noonOf(date), durationS: 3600, rpe: 8 });

  it('recomputes CTL/ATL/TSB after a late import and a delete', async () => {
    const user = await newUser();
    const [early, late] = [daysAgo(4), daysAgo(2)];
    await pushActivity(user, session(late));
    expect(await pending(user)).toBe(1);
    expect(await recompute(user)).toBe(true);
    expect(await pending(user)).toBe(0);
    const first = await seriesOf(user);
    const today = first.at(-1)!.date;
    const expected = dailyLoadSeries([{ date: late, load: 100, method: 'srpe_if', sport: 'run', isEstimate: false }], {
      to: today,
    });
    expect(first.map((d) => d.date)).toEqual(expected.map((d) => d.date));
    first.forEach((d, i) => {
      expect(d.ctl).toBeCloseTo(expected[i]!.ctl);
      expect(d.tsb).toBeCloseTo(expected[i]!.tsb);
    });

    // A session imported late, two days before: the series starts there, and the later days change.
    const id = await pushActivity(user, session(early));
    await recompute(user);
    const sessions = [early, late].map((date) => ({
      date,
      load: 100,
      method: 'srpe_if' as const,
      sport: 'run' as const,
      isEstimate: false,
    }));
    const second = await seriesOf(user);
    expect(second.map((d) => [d.date, d.load])).toEqual(
      dailyLoadSeries(sessions, { to: today }).map((d) => [d.date, d.load]),
    );
    const day = (rows: typeof first, date: string) => rows.find((d) => d.date === date)!;
    expect(day(second, late).ctl).toBeCloseTo(dailyLoadSeries(sessions, { to: late }).at(-1)!.ctl);
    expect(day(second, late).ctl).toBeGreaterThan(day(first, late).ctl);
    expect(day(second, late).tsb).toBeLessThan(0);

    // Deleting it brings its day back to zero and the later days back to the first series.
    const res = await http(app).delete(`/v1/activities/${id}`).set('authorization', bearer(user));
    expect(res.status).toBe(204);
    await recompute(user);
    const third = await seriesOf(user);
    expect(day(third, early)).toMatchObject({ load: 0, ctl: 0, atl: 0 });
    expect(day(third, late).ctl).toBeCloseTo(day(first, late).ctl);
    expect(day(third, today).tsb).toBeCloseTo(day(first, today).tsb);
  });

  it('syncs another sport (padel) with its subtype, counts its load by heart rate or RPE and adds it to the series', async () => {
    const user = await newUser();
    const padel = (date: string, overrides: Partial<ActivityData>) =>
      activityData({
        sport: 'other',
        subType: 'padel',
        startedAt: noonOf(date),
        durationS: 5400,
        movingTimeS: null,
        distanceM: null,
        elevationGainM: null,
        avgSpeedMps: null,
        maxSpeedMps: null,
        avgCadence: null,
        title: null,
        laps: [],
        ...overrides,
      });
    // No thresholds: the RPE gives the load (1.5 h at RPE 8 is 150).
    const date = daysAgo(3);
    const id = await pushActivity(user, padel(date, { avgHeartRate: null, rpe: 8 }));
    expect(await loadOf(id)).toMatchObject({ load: 150, method: 'srpe_if', estimate: false });

    const detail = await http(app).get(`/v1/activities/${id}`).set('authorization', bearer(user));
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ sport: 'other', subType: 'padel', pace: null, distanceM: null });
    const list = await http(app).get('/v1/activities?sport=other').set('authorization', bearer(user));
    expect(list.body.items.map((a: { id: string }) => a.id)).toEqual([id]);

    // With an LTHR and no RPE, the average heart rate gives the load (hrTSS from the summary, an estimate).
    await override(user, '2026-01-01', 170, 50);
    const next = daysAgo(2);
    const tennis = await pushActivity(user, padel(next, { subType: 'tennis', avgHeartRate: 140, rpe: null }));
    const byHeartRate = await loadOf(tennis);
    expect(byHeartRate).toMatchObject({ method: 'hrtss', estimate: true });
    // IF (140 − 50) / (170 − 50) = 0.75 over 1.5 h: 84.4.
    expect(byHeartRate!.load).toBeCloseTo(150 * 0.75 ** 2, 1);

    await recompute(user);
    const series = await seriesOf(user);
    expect(series.slice(0, 2).map((d) => [d.date, Math.round(d.load * 10) / 10])).toEqual([
      [date, 150],
      [next, Math.round(byHeartRate!.load! * 10) / 10],
    ]);
    expect(series[1]!.atl).toBeGreaterThan(series[0]!.atl);
  });

  it('recomputes a stored stream’s load and its days after a threshold change', async () => {
    const user = await newUser();
    const date = daysAgo(3);
    await override(user, '2026-01-01', 150, 50);
    const id = await pushActivity(user, activityData({ startedAt: noonOf(date), rpe: null }));
    const res = await http(app)
      .put(`/v1/activities/${id}/streams`)
      .set('authorization', bearer(user))
      .set('content-type', 'application/gzip')
      .send(gzipSync(JSON.stringify(runStream(1800))));
    expect(res.status).toBe(200);
    await recompute(user);
    const before = (await loadOf(id))!;
    expect(before).toMatchObject({ method: 'hrtss', stream: true });

    // A higher LTHR from that day on: a lower load on the same day.
    await override(user, date, 170, 50);
    expect(await recompute(user)).toBe(true);
    const after = (await loadOf(id))!;
    expect(after).toMatchObject({ method: 'hrtss', stream: true });
    expect(after.load).toBeLessThan(before.load!);
    const series = await seriesOf(user);
    expect(series.find((d) => d.date === date)!.load).toBeCloseTo(after.load!);
  });

  it('works a recompute queued before a consent withdrawal only after a new grant', async () => {
    const user = await newUser();
    const date = daysAgo(3);
    const thresholds = await http(app)
      .put('/v1/me/thresholds/2026-01-01')
      .set('authorization', bearer(user))
      .send({ hrMax: 190, hrRest: 50 });
    expect(thresholds.status).toBe(200);
    const id = await pushActivity(
      user,
      activityData({ startedAt: noonOf(date), movingTimeS: 3000, avgHeartRate: 160, rpe: null }),
    );
    // The derived rows the push wrote go, so only the queued recompute could write them again.
    await admin.execute(sql`delete from app.activity_load where activity_id = ${id}`);
    await admin.execute(sql`delete from app.vo2max_estimates where activity_id = ${id}`);
    const estimate = async () =>
      (await admin.execute(sql`select from app.vo2max_estimates where activity_id = ${id}`)).rows.length;
    const withdraw = await http(app)
      .put('/v1/me/consents/health_data')
      .set('authorization', bearer(user))
      .send({ granted: false, source: 'ios' });
    expect(withdraw.status).toBe(200);

    expect(await recomputeConsentedUserLoad(worker, storage, user.userId)).toBe(false);
    expect(await loadOf(id)).toBeUndefined();
    expect(await estimate()).toBe(0);
    expect(await seriesOf(user)).toEqual([]);
    expect(await pending(user)).toBe(1);

    const grant = { granted: true, consentVersion: consentVersions.health_data, source: 'ios' };
    expect(
      (await http(app).put('/v1/me/consents/health_data').set('authorization', bearer(user)).send(grant)).status,
    ).toBe(200);
    expect(await recomputeConsentedUserLoad(worker, storage, user.userId)).toBe(true);
    expect(await loadOf(id)).toBeDefined();
    expect(await estimate()).toBe(1);
    expect(await pending(user)).toBe(0);
  });

  it('serves the thresholds, their overrides and the training load', async () => {
    const user = await newUser();
    const get = (path: string) => http(app).get(path).set('authorization', bearer(user));
    // No overrides, no birth date: nothing known yet.
    const empty = await get('/v1/me/thresholds?date=2026-06-01');
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({ date: '2026-06-01', estimated: [], overrides: [], values: { lthr: null } });

    await override(user, '2026-01-01', 160, 50);
    const put = await http(app)
      .put('/v1/me/thresholds/2026-06-01')
      .set('authorization', bearer(user))
      .send({ hrMax: 190, lthr: null });
    expect(put.body).toMatchObject({
      date: '2026-06-01',
      values: { hrMax: 190, lthr: 160, hrRest: 50 },
      estimated: [],
    });
    expect(put.body.overrides.map((o: { validFrom: string }) => o.validFrom)).toEqual(['2026-01-01', '2026-06-01']);
    // The day before, the June override doesn't apply yet (and without an age there is no HRmax estimate).
    expect((await get('/v1/me/thresholds?date=2026-05-31')).body.values).toMatchObject({ hrMax: null, lthr: 160 });

    const bad = (body: object) =>
      http(app).put('/v1/me/thresholds/2026-06-01').set('authorization', bearer(user)).send(body);
    expect((await bad({})).status).toBe(400);
    expect((await bad({ lthr: 400 })).status).toBe(400);
    expect(
      (await http(app).put('/v1/me/thresholds/June').set('authorization', bearer(user)).send({ lthr: 150 })).status,
    ).toBe(400);
    const noConsent = await createUser(auth!);
    created.push(noConsent.userId);
    const refused = await http(app)
      .put('/v1/me/thresholds/2026-06-01')
      .set('authorization', bearer(noConsent))
      .send({ lthr: 150 });
    expect(refused.body).toMatchObject({ status: 403, code: 'consent_required' });

    const del = () => http(app).delete('/v1/me/thresholds/2026-06-01').set('authorization', bearer(user));
    expect((await del()).status).toBe(204);
    expect((await del()).status).toBe(404);

    // The series: pending until the worker ran, then the stored days of the range.
    const date = daysAgo(1);
    await pushActivity(user, session(date));
    const load = (from: string, to: string) => get(`/v1/training-load?from=${from}&to=${to}`);
    expect((await load(date, date)).body).toEqual({ days: [], pending: true });
    await recompute(user);
    const series = await load(daysAgo(10), daysAgo(0));
    expect(series.body.pending).toBe(false);
    expect(series.body.days[0]).toMatchObject({ date, load: 100 });
    expect((await load(date, daysAgo(3))).status).toBe(400);
    expect((await load('2024-01-01', '2026-01-01')).status).toBe(400);

    // Thresholds and the series are health data: refused after a withdrawal (invalid input still answers 400 first),
    // served again after a new grant.
    const consent = (body: object) =>
      http(app).put('/v1/me/consents/health_data').set('authorization', bearer(user)).send(body);
    expect((await consent({ granted: false, source: 'ios' })).status).toBe(200);
    for (const path of [
      '/v1/me/thresholds?date=2026-06-01',
      `/v1/training-load?from=${daysAgo(10)}&to=${daysAgo(0)}`,
    ]) {
      const refused = await get(path);
      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({ status: 403, code: 'consent_required' });
    }
    expect((await get('/v1/me/thresholds?date=June')).status).toBe(400);
    expect((await load(date, daysAgo(3))).status).toBe(400);
    const grant = { granted: true, consentVersion: consentVersions.health_data, source: 'ios' };
    expect((await consent(grant)).status).toBe(200);
    expect((await get('/v1/me/thresholds?date=2026-05-31')).body.values).toMatchObject({ lthr: 160 });
    expect((await load(daysAgo(10), daysAgo(0))).body.days[0]).toMatchObject({ date, load: 100 });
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

  it('upgrades a load stored before the series, in a zone PostgreSQL does not know, on its UTC day', async () => {
    const user = await newUser();
    const date = daysAgo(3);
    const id = await pushActivity(
      user,
      activityData({ startedAt: `${date}T23:30:00.000Z`, timeZone: 'Mars/Olympus', durationS: 3600, rpe: 8 }),
    );
    // As before the migration: a current load without its day, and no request.
    await admin.execute(sql`update app.activity_load set local_date = null where activity_id = ${id}`);
    await admin.execute(sql`delete from app.training_load_recompute where user_id = ${user.userId}`);
    // The migration's backfill, on an empty request table as at deploy; rolled back to leave other users' requests.
    let from: string | undefined;
    await admin
      .transaction(async (tx) => {
        await tx.execute(sql`delete from app.training_load_recompute`);
        await tx.execute(sql.raw(BACKFILL));
        from = (
          await tx.execute<{ from: string }>(
            sql`select from_date::text as from from app.training_load_recompute where user_id = ${user.userId}`,
          )
        ).rows[0]?.from;
        tx.rollback();
      })
      .catch(() => undefined);
    expect(from).toBe(date);
    await admin.execute(
      sql`insert into app.training_load_recompute (user_id, from_date) values (${user.userId}, ${from})`,
    );

    expect(await recompute(user)).toBe(true);
    expect((await seriesOf(user)).find((d) => d.date === date)?.load).toBe(100);
  });

  const revisionOf = async (id: string) =>
    (
      await admin.execute<{ revision: string }>(
        sql`select revision::text as revision from app.activity_streams where activity_id = ${id}`,
      )
    ).rows[0]?.revision;
  const loadRevisionOf = async (id: string) =>
    (
      await admin.execute<{ load: number | null; revision: string | null }>(
        sql`select load_value as load, stream_revision::text as revision from app.activity_load where activity_id = ${id}`,
      )
    ).rows[0];
  const hrStream = (heartRate: number) =>
    gzipSync(JSON.stringify({ ...runStream(1800), heartRate: Array.from({ length: 1800 }, () => heartRate) }));
  const uploadStream = async (user: Session, id: string, body: Buffer) => {
    const res = await http(app)
      .put(`/v1/activities/${id}/streams`)
      .set('authorization', bearer(user))
      .set('content-type', 'application/gzip')
      .send(body);
    expect(res.status).toBe(200);
  };
  const pauseOnOpen = (targetPath: string) => {
    let resolveEntered!: () => void;
    let resolveRelease!: () => void;
    const entered = new Promise<void>((resolve) => {
      resolveEntered = resolve;
    });
    const release = new Promise<void>((resolve) => {
      resolveRelease = resolve;
    });
    const wrapped: Storage = {
      ...storage,
      async open(bucket, path) {
        if (bucket === STREAM_BUCKET && path === targetPath) {
          resolveEntered();
          await release;
        }
        return storage.open(bucket, path);
      },
    };
    return { storage: wrapped, entered, release: resolveRelease };
  };

  /** Waits until a backend running a query with `match` waits for a lock, held by someone other than `notBy`. */
  const waitForBlocked = (match: string, notBy = 0) =>
    expect
      .poll(async () => {
        const { rows } = await admin.execute<{ waiting: boolean }>(
          sql`select exists (select from pg_stat_activity
              where query like ${`%${match}%`} and pid <> pg_backend_pid()
                and cardinality(pg_blocking_pids(pid)) > 0 and not ${notBy} = any(pg_blocking_pids(pid))) as waiting`,
        );
        return rows[0]?.waiting;
      })
      .toBe(true);

  it('makes a replacement upload wait for a running recompute, which then leaves the replacement’s load', async () => {
    const user = await newUser();
    const date = daysAgo(3);
    await override(user, '2026-01-01', 150, 50);
    const id = await pushActivity(user, activityData({ startedAt: noonOf(date), rpe: null }));
    await uploadStream(user, id, hrStream(120));
    await recompute(user);
    const revA = (await revisionOf(id))!;

    // Trigger a worker recompute by changing thresholds, pausing the worker while it fetches revision A.
    await override(user, date, 170, 50);
    const paused = pauseOnOpen(streamObjectPath(user.userId, id, revA));
    let run: Promise<boolean> | undefined;
    let upload: Promise<void> | undefined;
    try {
      run = recomputeConsentedUserLoad(worker, paused.storage, user.userId);
      await paused.entered;
      // The replacement upload (higher HR, much higher load) waits on the user's feed lock the worker holds.
      upload = uploadStream(user, id, hrStream(165));
      void upload.catch(() => undefined);
      await waitForBlocked('sync_begin');
    } finally {
      paused.release();
      await Promise.allSettled([run, upload]);
    }

    expect(await run).toBe(true);
    await upload;
    const uploaded = await loadRevisionOf(id);
    expect(uploaded?.revision).not.toBe(revA);
    expect(uploaded?.revision).toBe(await revisionOf(id));

    // Draining the upload's own recompute request keeps revision B's load and puts it in the series.
    expect(await recompute(user)).toBe(true);
    expect(await pending(user)).toBe(0);
    expect(await loadRevisionOf(id)).toEqual(uploaded);
    expect((await seriesOf(user)).find((d) => d.date === date)?.load).toBeCloseTo(uploaded!.load!);
  });

  it('runs a two-activity sync push and a stream upload of the second activity concurrently without deadlock', async () => {
    const user = await newUser();
    const [dayA, dayB] = [daysAgo(4), daysAgo(2)];
    await override(user, '2026-01-01', 150, 50);
    const dataA = activityData({ startedAt: noonOf(dayA), durationS: 3600, rpe: 8 });
    const dataB = activityData({ startedAt: noonOf(dayB), rpe: null });
    const idA = await pushActivity(user, dataA);
    const idB = await pushActivity(user, dataB);
    await recompute(user);
    const mutations = [
      {
        mutationId: randomUUID(),
        entity: 'activity',
        entityId: idA,
        op: 'upsert',
        baseVersion: 1,
        payload: { ...dataA, rpe: 6 },
      },
      {
        mutationId: randomUUID(),
        entity: 'activity',
        entityId: idB,
        op: 'upsert',
        baseVersion: 1,
        payload: { ...dataB, title: 'B' },
      },
    ];

    let upload: Promise<{ status: number }> | undefined;
    let pushed: Promise<{ status: number; body: unknown }> | undefined;
    try {
      await admin.transaction(async (tx) => {
        const blocker = (await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)).rows[0]!.pid;
        // Pause the upload after its own locks, just before it writes the stream row, its load and the queue row.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`activity_streams:${idB}`}, 0))`);
        upload = http(app)
          .put(`/v1/activities/${idB}/streams`)
          .set('authorization', bearer(user))
          .set('content-type', 'application/gzip')
          .send(hrStream(160))
          .then((res) => res);
        void upload.catch(() => undefined);
        await waitForBlocked('pg_advisory_xact_lock');
        // The push then waits too, on the upload's feed lock and not on this transaction. Without the upload taking the
        // feed first, the push edited A and queued a recompute, then waited for B (held `for share` by the upload),
        // and the upload, released here, waited for that queue row: a deadlock (40P01).
        pushed = http(app)
          .post('/v1/sync/push')
          .set('authorization', bearer(user))
          .send({ mutations })
          .then((res) => res);
        void pushed.catch(() => undefined);
        await waitForBlocked('', blocker);
      });
    } finally {
      await Promise.allSettled([upload, pushed]);
    }

    expect((await upload)!.status).toBe(200);
    const res = (await pushed)!;
    expect(res.status).toBe(200);
    expect(SyncPushResponse.parse(res.body).results.map(({ status }) => status)).toEqual(['applied', 'applied']);
    expect(await recompute(user)).toBe(true);
    const series = await seriesOf(user);
    expect(series.find((d) => d.date === dayA)?.load).toBeCloseTo(100 * 0.875 ** 2);
    expect(series.find((d) => d.date === dayB)?.load).toBeCloseTo((await loadOf(idB))!.load!);
  });

  it('refuses at write time a load from a revision a replacement superseded after it was read', async () => {
    const user = await newUser();
    await override(user, '2026-01-01', 150, 50);
    const id = await pushActivity(user, activityData({ startedAt: noonOf(daysAgo(3)), rpe: null }));
    await uploadStream(user, id, hrStream(120));
    const revA = (await revisionOf(id))!;
    const before = await loadRevisionOf(id);
    const stream = {
      revision: revA,
      stream: { ...runStream(1800), heartRate: Array.from({ length: 1800 }, () => 160) },
    };
    const dialect = new PgDialect();

    // The `select` guard: a replacement commits after `refreshActivityLoad` read revision A, before its write.
    const revB = randomUUID();
    const first = await withWorkerTx(worker, user.userId, (tx) => {
      const intercepted = new Proxy(tx, {
        get(target, prop, receiver) {
          if (prop !== 'execute') return Reflect.get(target, prop, receiver);
          return async (query: SQL) => {
            if (dialect.sqlToQuery(query).sql.includes('insert into app.activity_load'))
              await admin.execute(sql`update app.activity_streams set revision = ${revB} where activity_id = ${id}`);
            return target.execute(query);
          };
        },
      });
      return refreshActivityLoad(intercepted, id, stream, false);
    });
    expect(first).toBe('stale_revision');
    expect(await loadRevisionOf(id)).toEqual(before);

    // The `do update` guard: a writer holds the load row with revision C while the worker's write waits for it; the
    // worker's statement still sees revision B in `activity_streams` but re-checks the load row once it is released.
    const revC = randomUUID();
    let second: Promise<string> | undefined;
    try {
      await admin.transaction(async (tx) => {
        await tx.execute(sql`update app.activity_streams set revision = ${revC} where activity_id = ${id}`);
        await tx.execute(
          sql`update app.activity_load set load_value = 99, stream_revision = ${revC} where activity_id = ${id}`,
        );
        second = withWorkerTx(worker, user.userId, (workerTx) =>
          refreshActivityLoad(workerTx, id, { ...stream, revision: revB }, false),
        );
        void second.catch(() => undefined);
        await waitForBlocked('insert into app.activity_load');
      });
    } finally {
      await Promise.allSettled([second]);
    }
    expect(await second).toBe('stale_revision');
    expect(await loadRevisionOf(id)).toEqual({ load: 99, revision: revC });
  });

  it('serializes concurrent workers for the same user so an older run cannot overwrite a newer series', async () => {
    const user = await newUser();
    const date = daysAgo(3);
    await override(user, '2026-01-01', 150, 50);
    const id = await pushActivity(user, activityData({ startedAt: noonOf(date), rpe: null }));
    await uploadStream(user, id, hrStream(145));
    await recompute(user);
    const revA = (await revisionOf(id))!;

    // First threshold change starts Worker 1; pause it after it has taken the per-user sync_state lock.
    await override(user, date, 160, 50);
    const paused = pauseOnOpen(streamObjectPath(user.userId, id, revA));
    let worker1: Promise<boolean> | undefined;
    let worker2: Promise<boolean> | undefined;
    try {
      worker1 = recomputeConsentedUserLoad(worker, paused.storage, user.userId);
      await paused.entered;

      // Worker 2 must wait on the per-user sync_state lock rather than racing ahead of Worker 1.
      worker2 = recomputeConsentedUserLoad(worker, storage, user.userId);
      await expect
        .poll(async () => {
          const { rows } = await admin.execute<{ waiting: boolean }>(
            sql`select exists (select from pg_stat_activity
                where query like '%from app.sync_state%for update%'
                  and cardinality(pg_blocking_pids(pid)) > 0) as waiting`,
          );
          return rows[0]?.waiting;
        })
        .toBe(true);

      // A newer threshold override arrives while Worker 1 is still in flight and Worker 2 is waiting.
      await override(user, date, 180, 50);
    } finally {
      paused.release();
      await Promise.allSettled([worker1, worker2]);
    }

    expect(await worker1).toBe(true);
    expect(await worker2).toBe(true);
    expect(await pending(user)).toBe(0);

    // Worker 2 ran after Worker 1 committed, so both activity_load and daily_training_load reflect LTHR 180.
    const finalLoad = (await loadOf(id))!.load!;
    expect((await seriesOf(user)).find((d) => d.date === date)?.load).toBeCloseTo(finalLoad);
    // Verify the final load matches LTHR 180 (IF = (145 - 50) / (180 - 50) = 95/130, 0.5 h -> ~26.7).
    expect(finalLoad).toBeCloseTo(50 * (95 / 130) ** 2, 0);
    expect(await recompute(user)).toBe(false);
  });

  it('keeps a recompute request pending with a diagnostic when a stream object is missing and repairs after restore', async () => {
    const user = await newUser();
    const [first, second] = [daysAgo(4), daysAgo(2)];
    await override(user, '2026-01-01', 150, 50);
    const id1 = await pushActivity(user, activityData({ startedAt: noonOf(first), rpe: null }));
    const streamBytes = hrStream(145);
    await uploadStream(user, id1, streamBytes);
    const id2 = await pushActivity(user, session(second));
    await recompute(user);

    const before = (await loadOf(id1))!;
    const revA = (await revisionOf(id1))!;
    const objectPath = streamObjectPath(user.userId, id1, revA);

    // Change thresholds (making id1 stale) and edit id2 (healthy summary change), then remove id1's Storage object.
    await override(user, first, 170, 50);
    await edit(user, id2, { rpe: 6 });
    await storage.remove(STREAM_BUCKET, [objectPath]);

    const missing: MissingStream[] = [];
    expect(
      await recomputeConsentedUserLoad(worker, storage, user.userId, {
        onMissingStream: (event) => missing.push(event),
      }),
    ).toBe(false);
    expect(missing).toEqual([{ userId: user.userId, activityId: id1, revision: revA }]);
    expect(await pending(user)).toBe(1);
    expect(await loadOf(id1)).toEqual(before);
    // Healthy activities still update in the daily series while id1 awaits stream restoration.
    expect((await seriesOf(user)).find((d) => d.date === second)?.load).toBeCloseTo(100 * 0.875 ** 2);

    // Restore the missing object in Storage: the next worker run repairs id1's load and series and clears the request.
    await storage.upload(STREAM_BUCKET, objectPath, streamBytes, 'application/gzip');
    expect(
      await recomputeConsentedUserLoad(worker, storage, user.userId, {
        onMissingStream: (event) => missing.push(event),
      }),
    ).toBe(true);
    expect(missing).toHaveLength(1);
    expect(await pending(user)).toBe(0);

    const after = (await loadOf(id1))!;
    expect(after.load).toBeLessThan(before.load!);
    expect((await seriesOf(user)).find((d) => d.date === first)?.load).toBeCloseTo(after.load!);
  });
});
