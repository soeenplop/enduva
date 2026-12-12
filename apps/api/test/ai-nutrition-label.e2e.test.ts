// Nutrition label scans (#472) against the LOCAL Supabase stack with Storage: the photo goes through the signed upload
// into the private `meal-photos` bucket, is read once (from a recorded fixture) and deleted; the result only comes
// back, nothing is stored but the usage; consents, ownership and the photo's format are enforced.
import { type ConsentPurpose, consentVersions, NutritionLabel, NutritionLabelScanUpload } from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ModelRegistry } from '../src/ai/models.js';
import { labelPhotoPath } from '../src/ai/nutrition/label.js';
import { MEAL_PHOTO_BUCKET, mealPhotoPath } from '../src/ai/nutrition/recognition.js';
import { nutritionLabelPrompt } from '../src/ai/prompts/nutrition-label.js';
import { deleteUserObjects, type Storage, supabaseStorage } from '../src/storage/storage.js';
import { fixtureModels, loadRecording, replay } from './ai-fixtures.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { LABEL_PHOTO_DE } from './nutrition-label-fixtures.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: nutrition label e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

describe.skipIf(auth === undefined)('nutrition label scans (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let secondApp: NestExpressApplication;
  let admin: Database;
  let storage: Storage;
  const users: string[] = [];
  // The app reads the registry per call, so each test can swap in a fresh replay.
  const fresh = () => replay(loadRecording('nutrition-label-de', nutritionLabelPrompt));
  const models: { -readonly [K in keyof ModelRegistry]: ModelRegistry[K] } = fixtureModels(fresh());

  beforeAll(async () => {
    if (auth === undefined) return;
    const supabaseUrl = auth.issuer.replace(/\/auth\/v1$/, '');
    const env = testEnv({
      DATABASE_URL: LOCAL_POOLER_URL,
      AUTH_ISSUER: auth.issuer,
      SUPABASE_URL: supabaseUrl,
      SUPABASE_SECRET_KEY: auth.secretKey,
      PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
    });
    storage = supabaseStorage(supabaseUrl, auth.secretKey);
    app = await createTestApp(env, { models, storage });
    secondApp = await createTestApp(env, { models, storage });
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
  });

  afterAll(async () => {
    await secondApp?.close();
    await app?.close();
    for (const userId of users) await deleteUserObjects(storage, userId).catch(() => undefined);
    await Promise.allSettled(users.map((userId) => deleteUser(auth!, userId)));
    await admin?.$client.end();
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  async function newUser(...purposes: ConsentPurpose[]): Promise<Session> {
    const session = await createUser(auth!);
    users.push(session.userId);
    for (const purpose of purposes) {
      const res = await http(app)
        .put(`/v1/me/consents/${purpose}`)
        .set('authorization', bearer(session))
        .send({ granted: true, consentVersion: consentVersions[purpose], source: 'web' });
      expect(res.status).toBe(200);
    }
    return session;
  }
  const create = (user: Session) => http(app).post('/v1/ai/nutrition/label-scans').set('authorization', bearer(user));
  const read = (user: Session, id: string, instance = app) =>
    http(instance).post(`/v1/ai/nutrition/label-scans/${id}/read`).set('authorization', bearer(user));
  async function uploaded(user: Session, body: Uint8Array): Promise<string> {
    const res = await create(user);
    expect(res.status).toBe(201);
    const { id, upload } = NutritionLabelScanUpload.parse(res.body);
    const put = await fetch(upload.url, { method: 'PUT', body, headers: { 'content-type': 'image/jpeg' } });
    expect(put.status).toBe(200);
    return id;
  }

  it('reads an uploaded label once, deletes the photo and stores nothing but the usage', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const model = fresh();
    models.vision = model;
    const id = await uploaded(user, LABEL_PHOTO_DE);

    const res = await read(user, id);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(NutritionLabel.parse(res.body)).toMatchObject({
      name: 'Kernige Haferflocken',
      basis: 'g',
      nutrients: { energyKcal: 372, fat: 7, fibre: null, salt: 0.02 },
      barcode: '4000540000108',
      prompt: 'nutrition-label@1',
      model: 'fixture-model',
    });
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(await storage.download(MEAL_PHOTO_BUCKET, labelPhotoPath(user.userId, id))).toBeUndefined();
    // Read once: the photo is gone.
    expect((await read(user, id)).body).toMatchObject({ code: 'not_found' });
    const { rows } = await admin.execute<{ prompt: string }>(
      sql`select prompt from app.ai_usage where user_id = ${user.userId}`,
    );
    expect(rows).toEqual([{ prompt: 'nutrition-label@1' }]);
  });

  it('needs the AI nutrition consent before the upload', async () => {
    const user = await newUser('health_data');
    expect((await create(user)).body).toMatchObject({ status: 403, code: 'ai_consent_required' });
  });

  it('refuses another user’s photo and a photo that is not an image, deleting it unsent', async () => {
    const owner = await newUser('health_data', 'ai_nutrition');
    const other = await newUser('health_data', 'ai_nutrition');
    const model = fresh();
    models.vision = model;
    const id = await uploaded(owner, LABEL_PHOTO_DE);
    // The path is the caller's own: another user finds nothing.
    expect((await read(other, id)).status).toBe(404);
    expect(await storage.download(MEAL_PHOTO_BUCKET, labelPhotoPath(owner.userId, id))).toBeDefined();

    const text = await uploaded(owner, new TextEncoder().encode('not a photo'));
    expect((await read(owner, text)).body).toMatchObject({ status: 415, code: 'unsupported_media_type' });
    expect(await storage.download(MEAL_PHOTO_BUCKET, labelPhotoPath(owner.userId, text))).toBeUndefined();
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it('never reaches a meal recognition’s photo', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const model = fresh();
    models.vision = model;
    const res = await http(app)
      .post('/v1/ai/nutrition/recognitions')
      .set('authorization', bearer(user))
      .send({ photo: true });
    expect(res.status).toBe(201);
    const { recognition, upload } = res.body as { recognition: { id: string }; upload: { url: string } };
    const uploadUrl = new URL(upload.url);
    const put = await http(app)
      .put(`${uploadUrl.pathname}${uploadUrl.search}`)
      .set('content-type', 'image/jpeg')
      .send(Buffer.from(LABEL_PHOTO_DE));
    expect(put.status).toBe(204);

    // The recognition's id as a scan id names a path under `labels/`: nothing there.
    expect((await read(user, recognition.id)).body).toMatchObject({ code: 'not_found' });
    expect(await storage.download(MEAL_PHOTO_BUCKET, mealPhotoPath(user.userId, recognition.id))).toBeDefined();
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it('rejects reads on another API instance while the photo is awaiting deletion', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const model = fresh();
    models.vision = model;
    const id = await uploaded(user, LABEL_PHOTO_DE);
    const deleting = Promise.withResolvers<void>();
    const allowDeletion = Promise.withResolvers<void>();
    const remove = storage.remove.bind(storage);
    const removal = vi.spyOn(storage, 'remove').mockImplementation(async (bucket, paths) => {
      deleting.resolve();
      await allowDeletion.promise;
      await remove(bucket, paths);
    });
    const download = vi.spyOn(storage, 'download');
    const first = read(user, id).then((response) => response);
    try {
      await Promise.race([
        deleting.promise,
        first.then(() => {
          throw new Error('The first read finished without reaching photo deletion');
        }),
      ]);
      expect((await read(user, id, secondApp)).body).toMatchObject({ status: 429, code: 'rate_limited' });
      expect(download).toHaveBeenCalledTimes(1);
      expect(removal).toHaveBeenCalledTimes(1);
    } finally {
      allowDeletion.resolve();
      try {
        expect((await first).status).toBe(200);
      } finally {
        download.mockRestore();
        removal.mockRestore();
      }
    }
    const consumed = await read(user, id, secondApp);
    expect(consumed.status).toBe(404);
    expect(consumed.body).toMatchObject({ status: 404, code: 'not_found' });
    expect(model.doGenerateCalls).toHaveLength(1);
  });
});
