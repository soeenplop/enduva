// Diary sync (task 3.3) against the LOCAL Supabase stack: custom foods, diary entries (food and quick-add), water and
// favourites through push and pull (ADR-0004), the health-data consent of entries (also its revocation), nutrient snapshots that outlive
// changes to their food, one live favourite per food, and custom foods private to their owner.
import { randomUUID } from 'node:crypto';

import {
  consentVersions,
  type CustomFoodData,
  type DiaryEntryData,
  type DiaryNutrients,
  SyncPullResponse,
  type SyncMutationResult,
  SyncPushResponse,
  SyncSnapshotResponse,
} from '@enduva/contracts';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: diary sync e2e tests need `db:start` + `db:reset`');

const nutrients = (overrides: Partial<DiaryNutrients> = {}): DiaryNutrients => ({
  energyKcal: null,
  energyKj: null,
  protein: null,
  fat: null,
  saturatedFat: null,
  carbohydrate: null,
  sugar: null,
  fibre: null,
  salt: null,
  water: null,
  alcohol: null,
  ...overrides,
});
const customFood = (overrides: Partial<CustomFoodData> = {}): CustomFoodData => ({
  name: 'Granola',
  brand: null,
  basis: 'g',
  nutrients: nutrients({ energyKcal: 450, protein: 10, fat: 15, carbohydrate: 60 }),
  servings: [{ unit: 'portion', grams: 60 }],
  origin: 'manual',
  ...overrides,
});
/** An entry as these devices send and read it: without the dish link, a sync feature they don't name (task 3.9). */
type DeviceEntry = Omit<DiaryEntryData, 'dishId' | 'dishFraction'>;
const entry = (overrides: Partial<DeviceEntry> = {}): DeviceEntry => ({
  date: '2026-12-07',
  meal: 'breakfast',
  foodSource: null,
  foodRef: null,
  name: null,
  amount: null,
  amountUnit: null,
  servingUnit: null,
  servingCount: null,
  nutrients: nutrients({ energyKcal: 300 }),
  source: 'manual',
  ...overrides,
});

interface Mutation {
  readonly entity: string;
  readonly entityId?: string;
  readonly op?: 'upsert' | 'delete' | 'restore';
  readonly baseVersion?: number;
  readonly payload?: unknown;
}

describe.skipIf(auth === undefined)('diary sync (e2e, local Supabase)', () => {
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
      }),
    );
  });

  afterAll(async () => {
    await app?.close();
    await Promise.allSettled(created.map((userId) => deleteUser(auth!, userId)));
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  async function newUser(consent = true): Promise<Session> {
    const session = await createUser(auth!);
    created.push(session.userId);
    if (!consent) return session;
    const body = { granted: true, consentVersion: consentVersions.health_data, source: 'ios' };
    const res = await http(app).put('/v1/me/consents/health_data').set('authorization', bearer(session)).send(body);
    expect(res.status).toBe(200);
    return session;
  }
  async function push(user: Session, ...mutations: Mutation[]): Promise<SyncMutationResult[]> {
    const body = {
      mutations: mutations.map((m) => ({ mutationId: randomUUID(), entityId: randomUUID(), op: 'upsert', ...m })),
    };
    const res = await http(app).post('/v1/sync/push').set('authorization', bearer(user)).send(body);
    expect(res.status).toBe(200);
    return SyncPushResponse.parse(res.body).results;
  }
  async function pull(user: Session) {
    const res = await http(app).get('/v1/sync/pull').query({ limit: 1000 }).set('authorization', bearer(user));
    expect(res.status).toBe(200);
    return SyncPullResponse.parse(res.body).changes;
  }
  const statuses = (results: readonly SyncMutationResult[]) => results.map((r) => [r.status, r.reason]);

  it('syncs a custom food, an entry logging it, a quick-add, water and a favourite', async () => {
    const user = await newUser();
    const food = randomUUID();
    const logged = entry({
      foodSource: 'custom',
      foodRef: food,
      name: 'Granola',
      amount: 90,
      amountUnit: 'g',
      servingUnit: 'portion',
      servingCount: 1.5,
      nutrients: nutrients({ energyKcal: 405, protein: 9, fat: 13.5, carbohydrate: 54 }),
    });
    const quickAdd = entry({ meal: 'snack', nutrients: nutrients({ energyKcal: 250, protein: 20 }) });
    const results = await push(
      user,
      { entity: 'custom_food', entityId: food, payload: customFood() },
      { entity: 'diary_entry', payload: logged },
      { entity: 'diary_entry', payload: { ...quickAdd, nutrients: { energyKcal: 250, protein: 20 } } },
      { entity: 'water_entry', payload: { date: '2026-12-07', amountMl: 330 } },
      { entity: 'favourite_food', payload: { foodSource: 'bls', foodRef: 'B100000', name: 'Vollkornbrot' } },
    );
    expect(results.every((r) => r.status === 'applied')).toBe(true);

    const changes = await pull(user);
    const data = (entity: string) => changes.filter((c) => c.entity === entity).map((c) => c.data);
    expect(data('custom_food')).toEqual([customFood()]);
    // A left-out nutrient is null: the snapshot always has every field.
    expect(data('diary_entry')).toHaveLength(2);
    expect(data('diary_entry')).toEqual(expect.arrayContaining([logged, quickAdd]));
    expect(data('water_entry')).toEqual([{ date: '2026-12-07', amountMl: 330 }]);
    expect(data('favourite_food')).toEqual([{ foodSource: 'bls', foodRef: 'B100000', name: 'Vollkornbrot' }]);
  });

  it('needs the health-data consent for diary and water entries, not for foods and favourites', async () => {
    const user = await newUser(false);
    const results = await push(
      user,
      { entity: 'custom_food', payload: customFood() },
      { entity: 'favourite_food', payload: { foodSource: 'off', foodRef: '4000000000000', name: 'Müsli' } },
      { entity: 'diary_entry', payload: entry() },
      { entity: 'water_entry', payload: { date: '2026-12-07', amountMl: 250 } },
    );
    expect(statuses(results)).toEqual([
      ['applied', null],
      ['applied', null],
      ['rejected', 'consent_required'],
      ['rejected', 'consent_required'],
    ]);
  });

  it('returns no live diary or water entry through pull or snapshot once the consent is revoked', async () => {
    const user = await newUser();
    const results = await push(
      user,
      { entity: 'custom_food', payload: customFood() },
      { entity: 'diary_entry', payload: entry() },
      { entity: 'water_entry', payload: { date: '2026-12-07', amountMl: 250 } },
    );
    expect(results.every((r) => r.status === 'applied')).toBe(true);
    const revoke = await http(app)
      .put('/v1/me/consents/health_data')
      .set('authorization', bearer(user))
      .send({ granted: false, source: 'ios' });
    expect(revoke.status).toBe(200);

    const snapshot = await http(app).get('/v1/sync/snapshot').set('authorization', bearer(user));
    expect(snapshot.status).toBe(200);
    // Foods aren't health data and stay.
    const entities = (records: readonly { entity: string }[]) => records.map((r) => r.entity);
    expect(entities(await pull(user))).toEqual(['custom_food']);
    expect(entities(SyncSnapshotResponse.parse(snapshot.body).records)).toEqual(['custom_food']);
  });

  it('refuses an entry whose food has no amount', async () => {
    const user = await newUser();
    const results = await push(user, {
      entity: 'diary_entry',
      payload: entry({ foodSource: 'bls', foodRef: 'B100000', name: 'Vollkornbrot' }),
    });
    expect(statuses(results)).toEqual([['rejected', 'invalid_payload']]);
  });

  it('keeps an entry’s nutrient snapshot when its food changes or is deleted', async () => {
    const user = await newUser();
    const [food, logged] = [randomUUID(), randomUUID()];
    const snapshot = entry({ foodSource: 'custom', foodRef: food, name: 'Granola', amount: 60, amountUnit: 'g' });
    await push(
      user,
      { entity: 'custom_food', entityId: food, payload: customFood() },
      { entity: 'diary_entry', entityId: logged, payload: snapshot },
    );
    const edited = customFood({ name: 'Granola light', nutrients: nutrients({ energyKcal: 350 }) });
    const results = await push(
      user,
      { entity: 'custom_food', entityId: food, baseVersion: 1, payload: edited },
      { entity: 'custom_food', entityId: food, op: 'delete', baseVersion: 2 },
    );
    expect(results.map((r) => r.status)).toEqual(['applied', 'applied']);

    const changes = await pull(user);
    expect(changes.find((c) => c.id === food)).toMatchObject({ deleted: true, data: null });
    expect(changes.find((c) => c.id === logged)).toMatchObject({ version: 1, data: snapshot });
  });

  it('keeps one live favourite per food', async () => {
    const user = await newUser();
    const favourite = { foodSource: 'bls', foodRef: 'B200000', name: 'Milch' };
    const first = randomUUID();
    const results = await push(
      user,
      { entity: 'favourite_food', entityId: first, payload: favourite },
      { entity: 'favourite_food', payload: favourite },
      { entity: 'favourite_food', entityId: first, op: 'delete', baseVersion: 1 },
      { entity: 'favourite_food', payload: favourite },
    );
    expect(statuses(results)).toEqual([
      ['applied', null],
      ['rejected', 'constraint_violation'],
      ['applied', null],
      ['applied', null],
    ]);
  });

  it('keeps custom foods private: another user neither pulls nor changes them', async () => {
    const [owner, other] = [await newUser(), await newUser()];
    const food = randomUUID();
    await push(owner, { entity: 'custom_food', entityId: food, payload: customFood() });

    expect((await pull(other)).some((c) => c.id === food)).toBe(false);
    const results = await push(
      other,
      { entity: 'custom_food', entityId: food, baseVersion: 1, payload: customFood({ name: 'Taken' }) },
      { entity: 'custom_food', entityId: food, op: 'delete', baseVersion: 1 },
      { entity: 'custom_food', entityId: food, payload: customFood({ name: 'Mine now' }) },
    );
    expect(statuses(results)).toEqual([
      ['gone', null],
      ['gone', null],
      ['rejected', 'id_conflict'],
    ]);
    expect((await pull(owner)).find((c) => c.id === food)).toMatchObject({ version: 1, data: customFood() });
  });
});
