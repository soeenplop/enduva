// Public share links and privacy zones (task 1.10a) against the LOCAL Supabase stack: privacy-zone CRUD & cap,
// redacted preview, explicit opt-in, strict allowlist, dynamic redaction, immediate revocation, consent withdrawal,
// activity & account deletion, cross-tenant denial, and Cache-Control: no-store on all responses including 404s.
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';

import {
  ActivityIndex,
  ActivityShare,
  ActivitySharePreview,
  consentVersions,
  PRIVACY_ZONE_MAX_PER_USER,
  PrivacyZone,
  PrivacyZoneList,
  Problem,
  PublicActivityShare,
  STREAM_FORMAT,
  type SyncMutation,
  SyncPushResponse,
} from '@enduva/contracts';
import { decodePolyline, haversineMetres, segmentIntersectsPrivacyZone } from '@enduva/domain';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { activityData } from './activity-fixtures.js';
import {
  banUser,
  deleteUser,
  LOCAL_POOLER_URL,
  localAuth,
  newUser as createUser,
  type Session,
} from './local-supabase.js';
import { PUBLIC_SHARE_LIMIT } from '../src/shares/public-shares.controller.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: shares e2e tests need `db:start` + `db:reset`');

/** The web server's SSR calls forward the visitor IP with this shared secret (src/client-ip.ts). */
const INTERNAL_SECRET = 'internal-client-ip-secret-for-tests-0123456789';
const HOME_LAT = 52.52;
const HOME_LNG = 13.4;
const offsetNorth = (lat: number, metres: number) => lat + metres / 111_195;

/** A 2.4 km straight north run from HOME (0 m .. 2400 m, 1 sample every 10 m, 3 s apart) with HR & distance. */
function routeWithZonesStream() {
  const count = 241;
  const time = Array.from({ length: count }, (_, i) => i * 3);
  const distance = Array.from({ length: count }, (_, i) => i * 10);
  const lat = distance.map((d) => offsetNorth(HOME_LAT, d));
  const lng = distance.map(() => HOME_LNG);
  const heartRate = Array.from({ length: count }, (_, i) => 140 + (i % 20));
  return { format: STREAM_FORMAT, time, lat, lng, distance, heartRate };
}

describe.skipIf(auth === undefined)('public share links & privacy zones (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  const created: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    app = await createTestApp(
      testEnv({
        DATABASE_URL: LOCAL_POOLER_URL,
        AUTH_ISSUER: auth.issuer,
        SUPABASE_URL: auth.issuer.replace(/\/auth\/v1$/, ''),
        SUPABASE_SECRET_KEY: auth.secretKey,
        PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
        INTERNAL_CLIENT_IP_SECRET: INTERNAL_SECRET,
      }),
    );
  });

  afterAll(async () => {
    await app?.close();
    await Promise.allSettled(created.map((userId) => deleteUser(auth!, userId)));
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;

  async function setConsent(user: Session, granted: boolean) {
    const body = granted
      ? { granted, consentVersion: consentVersions.health_data, source: 'web' }
      : { granted, source: 'web' };
    const res = await http(app).put('/v1/me/consents/health_data').set('authorization', bearer(user)).send(body);
    expect(res.status).toBe(200);
  }

  async function newUser(): Promise<Session> {
    const session = await createUser(auth!);
    created.push(session.userId);
    await setConsent(session, true);
    return session;
  }

  async function seedActivityWithStream(user: Session, overrides: Parameters<typeof activityData>[0] = {}) {
    const id = randomUUID();
    const mutations: SyncMutation[] = [
      {
        mutationId: randomUUID(),
        entity: 'activity',
        entityId: id,
        op: 'upsert',
        payload: activityData({
          title: 'Evening tempo run',
          description: 'Felt strong along the canal',
          privateNotes: 'SUPER_SECRET_PRIVATE_NOTE_XYZ',
          device: 'SECRET_GARMIN_FORERUNNER_965',
          externalId: `SECRET_EXT_${id}`,
          avgHeartRate: 152,
          maxHeartRate: 176,
          rpe: 7,
          ...overrides,
        }),
      },
    ];
    const pushed = await http(app).post('/v1/sync/push').set('authorization', bearer(user)).send({ mutations });
    expect(SyncPushResponse.parse(pushed.body).results[0]?.status).toBe('applied');

    const stream = gzipSync(JSON.stringify(routeWithZonesStream()));
    const uploaded = await http(app)
      .put(`/v1/activities/${id}/streams`)
      .set('authorization', bearer(user))
      .set('content-type', 'application/gzip')
      .send(stream);
    expect(uploaded.status).toBe(200);
    return id;
  }

  it('manages privacy zones with validation, cross-tenant isolation and per-user limit', async () => {
    const owner = await newUser();
    const other = await newUser();

    const empty = await http(app).get('/v1/privacy-zones').set('authorization', bearer(owner));
    expect(empty.status).toBe(200);
    expect(empty.headers['cache-control']).toBe('no-store');
    expect(PrivacyZoneList.parse(empty.body).items).toEqual([]);

    const bad = await http(app)
      .post('/v1/privacy-zones')
      .set('authorization', bearer(owner))
      .send({ label: 'Home', centerLat: HOME_LAT, centerLng: HOME_LNG, radiusM: 50 });
    expect(bad.status).toBe(400);
    expect(bad.headers['cache-control']).toBe('no-store');

    const createdRes = await http(app)
      .post('/v1/privacy-zones')
      .set('authorization', bearer(owner))
      .send({ label: '  Home  ', centerLat: HOME_LAT, centerLng: HOME_LNG, radiusM: 300 });
    expect(createdRes.status).toBe(201);
    expect(createdRes.headers['cache-control']).toBe('no-store');
    const zone = PrivacyZone.parse(createdRes.body);
    expect(zone).toMatchObject({ label: 'Home', centerLat: HOME_LAT, centerLng: HOME_LNG, radiusM: 300 });

    // Cross-tenant isolation.
    expect(
      PrivacyZoneList.parse((await http(app).get('/v1/privacy-zones').set('authorization', bearer(other))).body).items,
    ).toEqual([]);
    const hijackPatch = await http(app)
      .patch(`/v1/privacy-zones/${zone.id}`)
      .set('authorization', bearer(other))
      .send({ radiusM: 100 });
    expect(hijackPatch.status).toBe(404);
    expect(hijackPatch.headers['cache-control']).toBe('no-store');
    expect((await http(app).delete(`/v1/privacy-zones/${zone.id}`).set('authorization', bearer(other))).status).toBe(
      404,
    );

    // Owner updates and deletes.
    const patched = await http(app)
      .patch(`/v1/privacy-zones/${zone.id}`)
      .set('authorization', bearer(owner))
      .send({ label: 'Home updated', radiusM: 400 });
    expect(patched.status).toBe(200);
    expect(PrivacyZone.parse(patched.body)).toMatchObject({ id: zone.id, label: 'Home updated', radiusM: 400 });

    const del = await http(app).delete(`/v1/privacy-zones/${zone.id}`).set('authorization', bearer(owner));
    expect(del.status).toBe(204);
    expect(del.headers['cache-control']).toBe('no-store');

    // Limit enforcement (20 zones max).
    for (let i = 0; i < PRIVACY_ZONE_MAX_PER_USER; i++) {
      const res = await http(app)
        .post('/v1/privacy-zones')
        .set('authorization', bearer(owner))
        .send({ label: `Zone ${i}`, centerLat: 52.5 + i * 0.01, centerLng: 13.4, radiusM: 200 });
      expect(res.status).toBe(201);
    }
    const overLimit = await http(app)
      .post('/v1/privacy-zones')
      .set('authorization', bearer(owner))
      .send({ label: 'Too many', centerLat: 53.0, centerLng: 13.4, radiusM: 200 });
    expect(overLimit.status).toBe(409);
    expect(Problem.parse(overLimit.body).code).toBe('privacy_zone_limit');
    expect(overLimit.headers['cache-control']).toBe('no-store');
  });

  it('enforces opt-in defaults, strict allowlist, redacted preview, dynamic privacy zones and Cache-Control: no-store', async () => {
    const owner = await newUser();
    const other = await newUser();
    const activityId = await seedActivityWithStream(owner);

    // Verify private media and detail endpoints carry Cache-Control: no-store on both 200 and 404.
    const streamRes = await http(app).get(`/v1/activities/${activityId}/streams`).set('authorization', bearer(owner));
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers['cache-control']).toBe('no-store');
    const missingStream = await http(app)
      .get(`/v1/activities/${randomUUID()}/streams`)
      .set('authorization', bearer(owner));
    expect(missingStream.status).toBe(404);
    expect(missingStream.headers['cache-control']).toBe('no-store');

    // No share by default.
    const noShare = await http(app).get(`/v1/activities/${activityId}/share`).set('authorization', bearer(owner));
    expect(noShare.status).toBe(404);
    expect(noShare.headers['cache-control']).toBe('no-store');

    // Add two privacy zones: Home (0 m, radius 300 m) and Work mid-route (1200 m, radius 200 m).
    const workLat = offsetNorth(HOME_LAT, 1200);
    for (const z of [
      { label: 'Home', centerLat: HOME_LAT, centerLng: HOME_LNG, radiusM: 300 },
      { label: 'Work', centerLat: workLat, centerLng: HOME_LNG, radiusM: 200 },
    ]) {
      expect((await http(app).post('/v1/privacy-zones').set('authorization', bearer(owner)).send(z)).status).toBe(201);
    }

    // Preview with route hidden (default).
    const hiddenPreviewRes = await http(app)
      .post(`/v1/activities/${activityId}/share/preview`)
      .set('authorization', bearer(owner))
      .send({});
    expect(hiddenPreviewRes.status).toBe(200);
    expect(hiddenPreviewRes.headers['cache-control']).toBe('no-store');
    expect(ActivitySharePreview.parse(hiddenPreviewRes.body)).toEqual({
      includeRoute: false,
      includeHeartRate: false,
      segmentPolylines: [],
      redactedBounds: null,
      pointCount: 0,
      redactedPointCount: 0,
    });

    // Preview with route enabled: splits into 2 segments around Work, excludes Home and Work, bounds strictly from surviving points.
    const previewRes = await http(app)
      .post(`/v1/activities/${activityId}/share/preview`)
      .set('authorization', bearer(owner))
      .send({ includeRoute: true, includeHeartRate: false });
    expect(previewRes.status).toBe(200);
    const preview = ActivitySharePreview.parse(previewRes.body);
    expect(preview.segmentPolylines).toHaveLength(2);
    expect(preview.pointCount).toBe(241);
    expect(preview.redactedPointCount).toBeGreaterThan(0);
    expect(preview.redactedBounds).not.toBeNull();
    // Bounds start strictly outside the 300 m home zone.
    expect(preview.redactedBounds!.minLat).toBeGreaterThan(offsetNorth(HOME_LAT, 300));
    for (const poly of preview.segmentPolylines) {
      for (const [lat, lng] of decodePolyline(poly)) {
        expect(haversineMetres(lat, lng, HOME_LAT, HOME_LNG)).toBeGreaterThan(300);
        expect(haversineMetres(lat, lng, workLat, HOME_LNG)).toBeGreaterThan(200);
      }
    }

    // Opt in with defaults (route hidden, HR hidden).
    const putRes = await http(app)
      .put(`/v1/activities/${activityId}/share`)
      .set('authorization', bearer(owner))
      .send({});
    expect(putRes.status).toBe(200);
    expect(putRes.headers['cache-control']).toBe('no-store');
    const share = ActivityShare.parse(putRes.body);
    expect(share).toMatchObject({ activityId, includeRoute: false, includeHeartRate: false });
    expect(share.token.length).toBeGreaterThanOrEqual(32);

    // Cross-tenant denial on owner share endpoints.
    expect((await http(app).get(`/v1/activities/${activityId}/share`).set('authorization', bearer(other))).status).toBe(
      404,
    );
    expect(
      (await http(app).post(`/v1/activities/${activityId}/share/preview`).set('authorization', bearer(other)).send({}))
        .status,
    ).toBe(404);
    expect(
      (await http(app).put(`/v1/activities/${activityId}/share`).set('authorization', bearer(other)).send({})).status,
    ).toBe(404);
    expect(
      (await http(app).delete(`/v1/activities/${activityId}/share`).set('authorization', bearer(other))).status,
    ).toBe(404);

    // Public endpoint with defaults: strict allowlist, no private fields, no HR, no route.
    const pubDefaultRes = await http(app).get(`/v1/shares/${share.token}`);
    expect(pubDefaultRes.status).toBe(200);
    expect(pubDefaultRes.headers['cache-control']).toBe('no-store');
    const pubDefault = PublicActivityShare.parse(pubDefaultRes.body);
    expect(pubDefault).toMatchObject({
      sport: 'run',
      title: 'Evening tempo run',
      description: 'Felt strong along the canal',
      includeRoute: false,
      includeHeartRate: false,
    });
    expect(pubDefault.splits.length).toBeGreaterThan(0);
    expect(pubDefaultRes.body).not.toHaveProperty('privateNotes');
    expect(pubDefaultRes.body).not.toHaveProperty('device');
    expect(pubDefaultRes.body).not.toHaveProperty('externalId');
    expect(pubDefaultRes.body).not.toHaveProperty('userId');
    expect(pubDefaultRes.body).not.toHaveProperty('activityId');
    expect(pubDefaultRes.body).not.toHaveProperty('rpe');
    expect(pubDefaultRes.body).not.toHaveProperty('laps');
    expect(pubDefaultRes.body).not.toHaveProperty('avgHeartRate');
    expect(pubDefaultRes.body).not.toHaveProperty('maxHeartRate');
    expect(pubDefaultRes.body).not.toHaveProperty('route');
    for (const split of pubDefaultRes.body.splits as Record<string, unknown>[]) {
      expect(split).not.toHaveProperty('avgHeartRate');
      expect(split).not.toHaveProperty('maxHeartRate');
    }
    const rawDefault = JSON.stringify(pubDefaultRes.body);
    expect(rawDefault).not.toContain('SUPER_SECRET_PRIVATE_NOTE_XYZ');
    expect(rawDefault).not.toContain('SECRET_GARMIN_FORERUNNER_965');
    expect(rawDefault).not.toContain(`SECRET_EXT_${activityId}`);
    expect(rawDefault).not.toContain(owner.userId);

    // Enable route and HR: same token, route redacted, HR included, private fields still excluded.
    const putEnabledRes = await http(app)
      .put(`/v1/activities/${activityId}/share`)
      .set('authorization', bearer(owner))
      .send({ includeRoute: true, includeHeartRate: true });
    expect(putEnabledRes.status).toBe(200);
    expect(ActivityShare.parse(putEnabledRes.body).token).toBe(share.token);

    const pubEnabledRes = await http(app).get(`/v1/shares/${share.token}`);
    expect(pubEnabledRes.status).toBe(200);
    expect(pubEnabledRes.headers['cache-control']).toBe('no-store');
    const pubEnabled = PublicActivityShare.parse(pubEnabledRes.body);
    expect(pubEnabled.avgHeartRate).toBe(152);
    expect(pubEnabled.maxHeartRate).toBe(176);
    expect(pubEnabled.splits[0]?.avgHeartRate).toBeTypeOf('number');
    expect(pubEnabled.route).toEqual({
      segmentPolylines: preview.segmentPolylines,
      bounds: preview.redactedBounds,
    });
    expect(pubEnabledRes.body).not.toHaveProperty('privateNotes');
    expect(pubEnabledRes.body).not.toHaveProperty('device');
    expect(pubEnabledRes.body).not.toHaveProperty('externalId');

    // Adding a giant privacy zone covering the entire route immediately protects the existing share link.
    expect(
      (
        await http(app)
          .post('/v1/privacy-zones')
          .set('authorization', bearer(owner))
          .send({ label: 'City', centerLat: workLat, centerLng: HOME_LNG, radiusM: 5000 })
      ).status,
    ).toBe(201);
    const pubFullyRedacted = PublicActivityShare.parse((await http(app).get(`/v1/shares/${share.token}`)).body);
    expect(pubFullyRedacted.route).toEqual({ segmentPolylines: [], bounds: null });
  });

  it('returns 404 with Cache-Control: no-store immediately on revocation, consent withdrawal, activity deletion and account deletion', async () => {
    const owner = await newUser();
    const activityId = await seedActivityWithStream(owner);

    // Invalid token format -> 404 with no-store.
    const invalidTokenRes = await http(app).get('/v1/shares/bad');
    expect(invalidTokenRes.status).toBe(404);
    expect(invalidTokenRes.headers['cache-control']).toBe('no-store');

    // Share and revoke.
    const first = ActivityShare.parse(
      (
        await http(app)
          .put(`/v1/activities/${activityId}/share`)
          .set('authorization', bearer(owner))
          .send({ includeRoute: false, includeHeartRate: false })
      ).body,
    );
    expect((await http(app).get(`/v1/shares/${first.token}`)).status).toBe(200);

    const revokeRes = await http(app).delete(`/v1/activities/${activityId}/share`).set('authorization', bearer(owner));
    expect(revokeRes.status).toBe(204);
    expect(revokeRes.headers['cache-control']).toBe('no-store');

    const afterRevoke = await http(app).get(`/v1/shares/${first.token}`);
    expect(afterRevoke.status).toBe(404);
    expect(afterRevoke.headers['cache-control']).toBe('no-store');

    // Re-share generates a new token; the old revoked token stays 404.
    const second = ActivityShare.parse(
      (
        await http(app)
          .put(`/v1/activities/${activityId}/share`)
          .set('authorization', bearer(owner))
          .send({ includeRoute: false, includeHeartRate: false })
      ).body,
    );
    expect(second.token).not.toBe(first.token);
    expect((await http(app).get(`/v1/shares/${first.token}`)).status).toBe(404);
    expect((await http(app).get(`/v1/shares/${second.token}`)).status).toBe(200);

    // Withdrawing health_data consent immediately blocks public share and blocks creating/updating shares,
    // while explicit revocation still works.
    await setConsent(owner, false);
    const afterWithdrawal = await http(app).get(`/v1/shares/${second.token}`);
    expect(afterWithdrawal.status).toBe(404);
    expect(afterWithdrawal.headers['cache-control']).toBe('no-store');

    const putNoConsent = await http(app)
      .put(`/v1/activities/${activityId}/share`)
      .set('authorization', bearer(owner))
      .send({ includeRoute: false, includeHeartRate: false });
    expect(putNoConsent.status).toBe(403);
    expect(Problem.parse(putNoConsent.body).code).toBe('consent_required');

    const previewNoConsent = await http(app)
      .post(`/v1/activities/${activityId}/share/preview`)
      .set('authorization', bearer(owner))
      .send({ includeRoute: true, includeHeartRate: false });
    expect(previewNoConsent.status).toBe(403);
    expect(Problem.parse(previewNoConsent.body).code).toBe('consent_required');
    expect(previewNoConsent.headers['cache-control']).toBe('no-store');

    // The index, which works without the consent, says which activity still has a link to revoke.
    const index = (await http(app).get('/v1/activities/index').set('authorization', bearer(owner))).body;
    expect(ActivityIndex.parse(index).items).toMatchObject([{ id: activityId, shared: true }]);
    expect(
      (await http(app).delete(`/v1/activities/${activityId}/share`).set('authorization', bearer(owner))).status,
    ).toBe(204);
    const revoked = (await http(app).get('/v1/activities/index').set('authorization', bearer(owner))).body;
    expect(ActivityIndex.parse(revoked).items).toMatchObject([{ id: activityId, shared: false }]);

    // Re-grant consent, re-share, then delete activity -> 404 immediately.
    await setConsent(owner, true);
    const third = ActivityShare.parse(
      (
        await http(app)
          .put(`/v1/activities/${activityId}/share`)
          .set('authorization', bearer(owner))
          .send({ includeRoute: false, includeHeartRate: false })
      ).body,
    );
    expect((await http(app).get(`/v1/shares/${third.token}`)).status).toBe(200);
    expect((await http(app).delete(`/v1/activities/${activityId}`).set('authorization', bearer(owner))).status).toBe(
      204,
    );
    const afterActivityDelete = await http(app).get(`/v1/shares/${third.token}`);
    expect(afterActivityDelete.status).toBe(404);
    expect(afterActivityDelete.headers['cache-control']).toBe('no-store');

    // Account deletion immediately blocks any active share before background purge.
    const activity2 = await seedActivityWithStream(owner);
    const fourth = ActivityShare.parse(
      (
        await http(app)
          .put(`/v1/activities/${activity2}/share`)
          .set('authorization', bearer(owner))
          .send({ includeRoute: false, includeHeartRate: false })
      ).body,
    );
    expect((await http(app).get(`/v1/shares/${fourth.token}`)).status).toBe(200);
    const delAccount = await http(app)
      .delete('/v1/me')
      .set('authorization', bearer(owner))
      .send({ confirmation: 'DELETE' });
    expect(delAccount.status).toBe(202);
    const afterAccountDelete = await http(app).get(`/v1/shares/${fourth.token}`);
    expect(afterAccountDelete.status).toBe(404);
    expect(afterAccountDelete.headers['cache-control']).toBe('no-store');
  });

  // ADR-0010 → Public shares: an owner banned or deleted at Auth (e.g. in the dashboard) no longer serves shares.
  it('serves no kilometre splits for an activity changed to another sport, privately or publicly', async () => {
    const owner = await newUser();
    const activityId = await seedActivityWithStream(owner);
    const before = await http(app).get(`/v1/activities/${activityId}`).set('authorization', bearer(owner));
    expect(before.body.streams.splits.length).toBeGreaterThan(0);
    const edit = await http(app)
      .patch(`/v1/activities/${activityId}`)
      .set('authorization', bearer(owner))
      .set('if-match', before.headers['etag'] as string)
      .send({ sport: 'other', subType: 'padel' });
    expect(edit.status).toBe(200);

    const after = await http(app).get(`/v1/activities/${activityId}`).set('authorization', bearer(owner));
    expect(after.body).toMatchObject({ sport: 'other', pace: null });
    expect(after.body.streams.splits).toEqual([]);
    const share = ActivityShare.parse(
      (await http(app).put(`/v1/activities/${activityId}/share`).set('authorization', bearer(owner)).send({})).body,
    );
    const pub = PublicActivityShare.parse((await http(app).get(`/v1/shares/${share.token}`)).body);
    expect(pub).toMatchObject({ sport: 'other', pace: null, splits: [] });
  });

  it('returns 404 for the share of an owner banned or deleted at Auth', async () => {
    const share = async (owner: Session) =>
      ActivityShare.parse(
        (
          await http(app)
            .put(`/v1/activities/${await seedActivityWithStream(owner)}/share`)
            .set('authorization', bearer(owner))
            .send({ includeRoute: false, includeHeartRate: false })
        ).body,
      ).token;
    const banned = await newUser();
    const bannedToken = await share(banned);
    const gone = await newUser();
    const goneToken = await share(gone);
    await banUser(auth!, banned.userId);
    await deleteUser(auth!, gone.userId);
    for (const token of [bannedToken, goneToken]) {
      const res = await http(app).get(`/v1/shares/${token}`);
      expect(res.status).toBe(404);
      expect(res.headers['cache-control']).toBe('no-store');
    }
  });

  it('splits polylines when consecutive outside fixes cross a 100 m privacy zone (including after stream thinning)', async () => {
    const owner = await newUser();
    const id = randomUUID();
    const pushed = await http(app)
      .post('/v1/sync/push')
      .set('authorization', bearer(owner))
      .send({
        mutations: [
          {
            mutationId: randomUUID(),
            entity: 'activity',
            entityId: id,
            op: 'upsert',
            payload: activityData({ title: 'Crossing check' }),
          },
        ],
      });
    expect(SyncPushResponse.parse(pushed.body).results[0]?.status).toBe('applied');

    // A 100 m privacy zone centered 500 m north of HOME.
    // Construct a 3,000-sample stream (so summarizeStream thins it to 2,500 points) that jumps cleanly across the
    // 100 m zone from 350 m south-of-zone-edge to 650 m north-of-zone-edge (zero samples inside the 100 m zone).
    const zoneCenterLat = offsetNorth(HOME_LAT, 500);
    const zone = { centerLat: zoneCenterLat, centerLng: HOME_LNG, radiusM: 100 };
    expect(
      (
        await http(app)
          .post('/v1/privacy-zones')
          .set('authorization', bearer(owner))
          .send({ label: 'Small zone', ...zone })
      ).status,
    ).toBe(201);

    const half = 1500;
    const count = half * 2;
    const time = Array.from({ length: count }, (_, i) => i);
    const distances = Array.from({ length: count }, (_, i) =>
      i < half ? (i / (half - 1)) * 350 : 650 + ((i - half) / (half - 1)) * 350,
    );
    const lat = distances.map((d) => offsetNorth(HOME_LAT, d));
    const lng = distances.map(() => HOME_LNG);
    const stream = gzipSync(JSON.stringify({ format: STREAM_FORMAT, time, lat, lng, distance: distances }));
    expect(
      (
        await http(app)
          .put(`/v1/activities/${id}/streams`)
          .set('authorization', bearer(owner))
          .set('content-type', 'application/gzip')
          .send(stream)
      ).status,
    ).toBe(200);

    const previewRes = await http(app)
      .post(`/v1/activities/${id}/share/preview`)
      .set('authorization', bearer(owner))
      .send({ includeRoute: true, includeHeartRate: false });
    expect(previewRes.status).toBe(200);
    const preview = ActivitySharePreview.parse(previewRes.body);
    expect(preview.segmentPolylines).toHaveLength(2);
    for (const poly of preview.segmentPolylines) {
      const decoded = decodePolyline(poly);
      for (let i = 1; i < decoded.length; i++) {
        expect(segmentIntersectsPrivacyZone(decoded[i - 1]!, decoded[i]!, [zone])).toBe(false);
      }
    }

    const share = ActivityShare.parse(
      (
        await http(app)
          .put(`/v1/activities/${id}/share`)
          .set('authorization', bearer(owner))
          .send({ includeRoute: true, includeHeartRate: false })
      ).body,
    );
    const pub = PublicActivityShare.parse((await http(app).get(`/v1/shares/${share.token}`)).body);
    expect(pub.route?.segmentPolylines).toHaveLength(2);
    for (const poly of pub.route!.segmentPolylines) {
      const decoded = decodePolyline(poly);
      for (let i = 1; i < decoded.length; i++) {
        expect(segmentIntersectsPrivacyZone(decoded[i - 1]!, decoded[i]!, [zone])).toBe(false);
      }
    }
  });

  it('revokes an active share when an activity is tombstoned via sync push so a later sync restore keeps it 404', async () => {
    const owner = await newUser();
    const payload = activityData({ title: 'Synced share' });
    const id = randomUUID();
    const createPush = await http(app)
      .post('/v1/sync/push')
      .set('authorization', bearer(owner))
      .send({
        mutations: [{ mutationId: randomUUID(), entity: 'activity', entityId: id, op: 'upsert', payload }],
      });
    const createdResult = SyncPushResponse.parse(createPush.body).results[0]!;
    expect(createdResult.status).toBe('applied');

    const share = ActivityShare.parse(
      (
        await http(app)
          .put(`/v1/activities/${id}/share`)
          .set('authorization', bearer(owner))
          .send({ includeRoute: false, includeHeartRate: false })
      ).body,
    );
    expect((await http(app).get(`/v1/shares/${share.token}`)).status).toBe(200);

    // Tombstone via sync push (op: 'delete').
    const deletePush = await http(app)
      .post('/v1/sync/push')
      .set('authorization', bearer(owner))
      .send({
        mutations: [
          {
            mutationId: randomUUID(),
            entity: 'activity',
            entityId: id,
            op: 'delete',
            baseVersion: createdResult.version!,
          },
        ],
      });
    const deletedResult = SyncPushResponse.parse(deletePush.body).results[0]!;
    expect(deletedResult.status).toBe('applied');
    expect((await http(app).get(`/v1/shares/${share.token}`)).status).toBe(404);

    // Restore via sync push (op: 'restore'): the old share token MUST still stay 404.
    const restorePush = await http(app)
      .post('/v1/sync/push')
      .set('authorization', bearer(owner))
      .send({
        mutations: [
          {
            mutationId: randomUUID(),
            entity: 'activity',
            entityId: id,
            op: 'restore',
            baseVersion: deletedResult.version!,
            payload,
          },
        ],
      });
    expect(SyncPushResponse.parse(restorePush.body).results[0]?.status).toBe('applied');

    const afterRestore = await http(app).get(`/v1/shares/${share.token}`);
    expect(afterRestore.status).toBe(404);
    expect(afterRestore.headers['cache-control']).toBe('no-store');
    expect((await http(app).get(`/v1/activities/${id}/share`).set('authorization', bearer(owner))).status).toBe(404);
  });

  it('throttles public share reads per forwarded visitor, so one visitor never blocks another', async () => {
    const owner = await newUser();
    const share = async (activityId: string) =>
      ActivityShare.parse(
        (
          await http(app)
            .put(`/v1/activities/${activityId}/share`)
            .set('authorization', bearer(owner))
            .send({ includeRoute: false, includeHeartRate: false })
        ).body,
      ).token;
    const valid = await share(await seedActivityWithStream(owner));
    const revokedActivity = await seedActivityWithStream(owner);
    const revoked = await share(revokedActivity);
    expect(
      (await http(app).delete(`/v1/activities/${revokedActivity}/share`).set('authorization', bearer(owner))).status,
    ).toBe(204);

    // As the web server's SSR: every request comes from one peer and carries the visitor IP.
    const visit = (ip: string, token: string) =>
      http(app)
        .get(`/v1/shares/${token}`)
        .set('x-enduva-client-ip', ip)
        .set('x-enduva-internal-secret', INTERNAL_SECRET);

    for (let i = 0; i < PUBLIC_SHARE_LIMIT; i++) expect((await visit('203.0.113.10', valid)).status).toBe(200);
    expect((await visit('203.0.113.10', valid)).status).toBe(429);

    expect((await visit('203.0.113.11', valid)).status).toBe(200);
    expect((await visit('203.0.113.11', revoked)).status).toBe(404);
  });
});
