// AI food recognition (task 3.8a) against the LOCAL Supabase stack with Storage: a description is recognised by the
// worker's step (`recognize`) from a recorded fixture in the user's language ("Auflauf" → a question about cheese),
// the answers refine the grams; a photo goes through the signed upload into the private `meal-photos` bucket, is sent
// once and deleted; consent, quota and ownership are enforced, and nothing is sent once a consent is withdrawn.
import {
  AI_RECOGNITION_MAX_PHOTO_BYTES,
  AiRecognition,
  AiRecognitionUpload,
  type ConsentPurpose,
  consentVersions,
  Problem,
} from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { type SQL, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { labelPhotoPath } from '../src/ai/nutrition/label.js';
import {
  labelScanLock,
  MEAL_PHOTO_RETENTION_HOURS,
  MEAL_PHOTO_BUCKET,
  RECOGNITION_SUBMIT_DEADLINE_MINUTES,
  recognize,
  sweepMealPhotos,
} from '../src/ai/nutrition/recognition.js';
import { mealPhotoUploadKey, mealPhotoUploadUrl, signMealPhotoUploadToken } from '../src/ai/nutrition/upload-token.js';
import { nutritionRecognitionPrompt, nutritionRefinementPrompt } from '../src/ai/prompts/nutrition-recognition.js';
import { deleteUserObjects, type Storage, StorageError, supabaseStorage } from '../src/storage/storage.js';
import { fixtureModels, loadRecording, replay } from './ai-fixtures.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { TEST_PHOTO } from './nutrition-fixtures.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: food recognition e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const WORKER_URL = 'postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:54322/postgres';
const API_PUBLIC_URL = 'http://127.0.0.1:3000';
const QUOTA = 3;
/** A sweep in a test fails on any user's error. */
const failOnUserError = (_userId: string, error: unknown) => {
  throw error;
};

describe.skipIf(auth === undefined)('AI food recognition (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let unconfigured: NestExpressApplication;
  /** Storage refuses reads and uploads, as in an outage. */
  let storageDown: NestExpressApplication;
  let admin: Database;
  let worker: Database;
  let storage: Storage;
  const users: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    const supabaseUrl = auth.issuer.replace(/\/auth\/v1$/, '');
    const env = testEnv({
      DATABASE_URL: LOCAL_POOLER_URL,
      AUTH_ISSUER: auth.issuer,
      SUPABASE_URL: supabaseUrl,
      SUPABASE_SECRET_KEY: auth.secretKey,
      PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
      AI_DAILY_QUOTA: String(QUOTA),
      API_PUBLIC_URL,
    });
    // The API never calls the model; it only needs to know AI is configured.
    const models = fixtureModels(replay(loadRecording('nutrition-recognition-de', nutritionRecognitionPrompt)));
    app = await createTestApp(env, { models });
    unconfigured = await createTestApp(env);
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    worker = createDatabase({ connectionString: WORKER_URL, max: 2 });
    storage = supabaseStorage(supabaseUrl, auth.secretKey);
    storageDown = await createTestApp(env, {
      models,
      storage: {
        ...storage,
        open: () => Promise.reject(new StorageError(503)),
        upload: () => Promise.reject(new StorageError(503)),
      },
    });
  });

  afterAll(async () => {
    await Promise.all([app?.close(), unconfigured?.close(), storageDown?.close()]);
    for (const userId of users) await deleteUserObjects(storage, userId).catch(() => undefined);
    await Promise.allSettled(users.map((userId) => deleteUser(auth!, userId)));
    await Promise.all([admin?.$client.end(), worker?.$client.end()]);
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  const setConsent = async (user: Session, purpose: ConsentPurpose, granted: boolean) => {
    const body = granted
      ? { granted, consentVersion: consentVersions[purpose], source: 'web' }
      : { granted, source: 'web' };
    const res = await http(app).put(`/v1/me/consents/${purpose}`).set('authorization', bearer(user)).send(body);
    expect(res.status).toBe(200);
  };
  async function newUser(...purposes: ConsentPurpose[]): Promise<Session> {
    const session = await createUser(auth!);
    users.push(session.userId);
    for (const purpose of purposes) await setConsent(session, purpose, true);
    return session;
  }
  const create = (user: Session, body: object, on = app) =>
    http(on).post('/v1/ai/nutrition/recognitions').set('authorization', bearer(user)).send(body);
  const get = (user: Session, id: string) =>
    http(app).get(`/v1/ai/nutrition/recognitions/${id}`).set('authorization', bearer(user));
  const submit = (user: Session, id: string) =>
    http(app).post(`/v1/ai/nutrition/recognitions/${id}/submit`).set('authorization', bearer(user));
  const answer = (user: Session, id: string, answers: object[]) =>
    http(app).post(`/v1/ai/nutrition/recognitions/${id}/answers`).set('authorization', bearer(user)).send({ answers });
  const putPhoto = (url: string, body: Uint8Array, contentType = 'image/jpeg', on = app) => {
    const parsed = new URL(url);
    return http(on).put(`${parsed.pathname}${parsed.search}`).set('content-type', contentType).send(Buffer.from(body));
  };
  const view = async (user: Session, id: string) => {
    const res = await get(user, id);
    expect(res.status).toBe(200);
    return AiRecognition.parse(res.body);
  };
  const work = async (user: Session, id: string, recording: string) => {
    const prompt = recording.startsWith('nutrition-refinement')
      ? nutritionRefinementPrompt
      : nutritionRecognitionPrompt;
    const model = replay(loadRecording(recording, prompt));
    const outcome = await recognize({ db: worker, models: fixtureModels(model), storage }, user.userId, id);
    return { outcome, model };
  };
  /**
   * Runs `during` while an admin transaction holds the recognition row after applying `change`; commits once
   * `during`'s statement waits for that lock and `beforeCommit` has resolved, and returns what `during` returned.
   */
  async function whileRowLocked<T>(
    id: string,
    change: SQL,
    during: () => PromiseLike<T>,
    beforeCommit: () => Promise<void> = async () => undefined,
  ): Promise<T> {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let holderPid!: (pid: number) => void;
    const pid = new Promise<number>((resolve) => (holderPid = resolve));
    const holder = admin.transaction(async (tx) => {
      const { rows } = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
      await tx.execute(sql`update app.ai_recognitions set ${change} where id = ${id}`);
      holderPid(rows[0]!.pid);
      await released;
    });
    const blocker = await pid;
    const result = Promise.resolve(during());
    for (let waited = 0; ; waited += 20) {
      const { rows } = await admin.execute<{ blocked: number }>(
        sql`select count(*)::int as blocked from pg_stat_activity where ${blocker} = any(pg_blocking_pids(pid))`,
      );
      if (rows[0]!.blocked > 0) break;
      if (waited > 10_000) throw new Error('nothing waited for the row lock');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await beforeCommit();
    release();
    await holder;
    return result;
  }
  const createText = async (user: Session, text = 'Auflauf mit Salat') => {
    const res = await create(user, { text });
    expect(res.status).toBe(201);
    return AiRecognitionUpload.parse(res.body).recognition;
  };

  it('offers the user’s custom food as a match, and no longer once it is deleted', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const food = {
      name: 'Nudelauflauf',
      brand: null,
      basis: 'g',
      nutrients: { energyKcal: 150, protein: 7, fat: 5, carbohydrate: 18 },
      servings: [],
      origin: 'manual',
    };
    const added = await http(app).post('/v1/custom-foods').set('authorization', bearer(user)).send(food);
    expect(added.status).toBe(201);
    const foodId = (added.body as { id: string }).id;
    const created = await createText(user);
    expect((await work(user, created.id, 'nutrition-recognition-de')).outcome).toBe('ready');
    const auflauf = (recognition: AiRecognition) => recognition.items.find((item) => item.name === 'Nudelauflauf')!;
    expect(auflauf(await view(user, created.id)).matches[0]).toMatchObject({
      source: 'custom',
      ref: foodId,
      name: 'Nudelauflauf',
      energyKcal: 150,
    });

    const deleted = await http(app)
      .delete(`/v1/custom-foods/${foodId}`)
      .set('authorization', bearer(user))
      .set('if-match', '"1"');
    expect(deleted.status).toBe(204);
    // The stored candidate is dropped on read; nothing else fit, so the AI estimate is the only one.
    expect(auflauf(await view(user, created.id)).matches).toEqual([
      expect.objectContaining({ source: 'ai_estimate', ref: null, name: 'Nudelauflauf' }),
    ]);
  });

  it('recognises an Auflauf, asks about the cheese and refines the grams with the answers', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const created = await createText(user);
    expect(created).toMatchObject({ status: 'pending', source: 'ai_text', text: 'Auflauf mit Salat', items: [] });

    expect((await work(user, created.id, 'nutrition-recognition-de')).outcome).toBe('ready');
    const first = await view(user, created.id);
    expect(first).toMatchObject({ status: 'ready', locale: 'de', prompt: 'nutrition-recognition@3', refined: false });
    expect(first.answerable).toBe(true);
    const cheese = first.questions.find((question) => /Käse/.test(question.text))!;
    expect(cheese.options).toContain('Viel Käse');
    const portion = first.questions.find((question) => question.id !== cheese.id)!;

    const answered = await answer(user, created.id, [
      { questionId: cheese.id, answer: 'Viel Käse' },
      { questionId: portion.id, answer: 'Großer Teller' },
    ]);
    expect(answered.status).toBe(202);
    expect(AiRecognition.parse(answered.body)).toMatchObject({ status: 'pending', answerable: false });
    // Answering twice while pending, or once refined, is refused.
    expect((await answer(user, created.id, [{ questionId: cheese.id, answer: 'x' }])).status).toBe(409);

    expect((await work(user, created.id, 'nutrition-refinement-de')).outcome).toBe('ready');
    const refined = await view(user, created.id);
    expect(refined).toMatchObject({
      status: 'ready',
      refined: true,
      answerable: false,
      prompt: 'nutrition-refinement@2',
    });
    expect(refined.answers).toHaveLength(2);
    const grams = (items: { grams: number }[]) => items.reduce((sum, item) => sum + item.grams, 0);
    expect(grams(refined.items)).toBeGreaterThan(grams(first.items));
    expect(refined.items.some((item) => /Käse/.test(item.name))).toBe(true);
    // The worker matched the items to the catalog (3.8b): the cheese to the seeded BLS Gouda, the Auflauf (not in the
    // seed) to the AI estimate alone.
    const cheeseItem = refined.items.find((item) => /Käse/.test(item.name))!;
    expect(cheeseItem.matches[0]).toMatchObject({ source: 'bls', ref: 'M402600', basis: 'g', energyKcal: 379 });
    expect(refined.items.find((item) => item.name === 'Nudelauflauf')!.matches).toEqual([
      expect.objectContaining({ source: 'ai_estimate', ref: null, name: 'Nudelauflauf', energyKcal: 140 }),
    ]);
    const conflict = await answer(user, created.id, [{ questionId: cheese.id, answer: 'x' }]);
    expect(Problem.parse(conflict.body).code).toBe('recognition_not_answerable');

    const usage = await admin.execute(
      sql`select feature, prompt from app.ai_usage where user_id = ${user.userId} order by created_at`,
    );
    expect(usage.rows).toEqual([
      { feature: 'nutrition_recognition', prompt: 'nutrition-recognition@3' },
      { feature: 'nutrition_recognition', prompt: 'nutrition-refinement@2' },
    ]);
  });

  it('groups dishes for a client that reads them, and refines them with the answers (#612)', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    await admin.execute(sql`update app.profiles set locale = 'en' where user_id = ${user.userId}`);
    const res = await create(user, { text: 'Tomato soup as a starter, then chicken curry with rice', dishes: true });
    expect(res.status).toBe(201);
    const created = AiRecognitionUpload.parse(res.body).recognition;
    expect(created).toMatchObject({ status: 'pending', items: [], dishes: [] });

    expect((await work(user, created.id, 'nutrition-recognition-two-dishes-en')).outcome).toBe('ready');
    const first = await view(user, created.id);
    expect(first.dishes!.map((dish) => [dish.name, dish.itemIds.length])).toEqual([
      ['Tomato soup', 3],
      ['Chicken curry with rice', 4],
    ]);
    const ids = new Set(first.items.map((item) => item.id));
    expect(first.dishes!.flatMap((dish) => dish.itemIds).every((id) => ids.has(id))).toBe(true);
    for (const item of first.items) expect(item.matches.length).toBeGreaterThan(0);

    expect(first.questions).toEqual([
      { id: 'q1', text: 'How large was the entire batch of curry?', options: ['Small', 'Medium', 'Large'] },
    ]);
    const [question] = first.questions;
    expect((await answer(user, created.id, [{ questionId: question!.id, answer: 'Large' }])).status).toBe(202);
    expect((await work(user, created.id, 'nutrition-refinement-two-dishes-en')).outcome).toBe('ready');
    const refined = await view(user, created.id);
    expect(refined).toMatchObject({ refined: true, prompt: 'nutrition-refinement@2' });
    const curry = refined.dishes!.find((dish) => dish.name === 'Chicken curry with rice')!;
    const rice = refined.items.find((item) => curry.itemIds.includes(item.id) && /rice/.test(item.name))!;
    expect(rice.grams).toBe(300);
  });

  it('refines a client without dishes from the ingredients, still one item per dish (#612)', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    await admin.execute(sql`update app.profiles set locale = 'en' where user_id = ${user.userId}`);
    const created = await createText(user, 'Tomato soup as a starter, then chicken curry with rice');
    expect((await work(user, created.id, 'nutrition-recognition-legacy-two-dishes-en')).outcome).toBe('ready');
    const first = await get(user, created.id);
    expect(first.body).not.toHaveProperty('dishes');
    expect(AiRecognition.parse(first.body).items.map((item) => [item.name, item.grams])).toEqual([
      ['Tomato soup', 430],
      ['Chicken curry with rice', 470],
    ]);
    expect(AiRecognition.parse(first.body).questions[0]?.text).toContain('percentage');
    const question = AiRecognition.parse(first.body).questions.find((q) => q.text.includes('entire batch'));
    expect((await answer(user, created.id, [{ questionId: question!.id, answer: 'Large' }])).status).toBe(202);
    // The recording holds the grouped first estimate as the refinement's input: a request without it is refused.
    expect((await work(user, created.id, 'nutrition-refinement-two-dishes-en')).outcome).toBe('ready');
    const refined = await get(user, created.id);
    expect(refined.body).not.toHaveProperty('dishes');
    expect(AiRecognition.parse(refined.body).items.map((item) => [item.name, item.grams])).toEqual([
      ['Tomato soup', 430],
      ['Chicken curry with rice', 620],
    ]);
  });

  it('gives a client without dishes each dish as one item, and no `dishes` (#612)', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const created = await createText(user, 'Chili con Carne mit einem Brötchen und einer Cola');
    expect((await work(user, created.id, 'nutrition-recognition-dish-items-de')).outcome).toBe('ready');
    const res = await get(user, created.id);
    expect(res.body).not.toHaveProperty('dishes');
    const recognition = AiRecognition.parse(res.body);
    expect(recognition.items.map((item) => [item.name, item.grams])).toEqual([
      ['Chili con Carne', 420],
      ['Brötchen', 60],
      ['Cola', 330],
    ]);
    // A retry under the same id must ask for the same shape.
    const id = crypto.randomUUID();
    expect((await create(user, { id, text: 'Chili', dishes: true })).status).toBe(201);
    expect(Problem.parse((await create(user, { id, text: 'Chili' })).body).code).toBe('already_exists');
  });

  it('refuses answers to unknown or repeated questions', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const { id } = await createText(user);
    await work(user, id, 'nutrition-recognition-de');
    for (const answers of [
      [{ questionId: 'q9', answer: 'Ja' }],
      [
        { questionId: 'q1', answer: 'Ja' },
        { questionId: 'q1', answer: 'Nein' },
      ],
      [],
    ])
      expect((await answer(user, id, answers)).status).toBe(400);
  });

  it('takes a photo through the short-lived API upload link, sends it once and deletes it', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const res = await create(user, { photo: true });
    expect(res.status).toBe(201);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    const { recognition, upload } = AiRecognitionUpload.parse(res.body);
    expect(recognition).toMatchObject({ status: 'awaiting_upload', source: 'ai_photo', text: null });
    expect(upload!.contentTypes).toEqual(['image/jpeg', 'image/png', 'image/webp']);
    expect(
      upload!.url.startsWith(`${API_PUBLIC_URL}/v1/ai/nutrition/recognitions/${recognition.id}/photo?token=`),
    ).toBe(true);

    // Browser CORS preflight on the photo upload route.
    const parsedUrl = new URL(upload!.url);
    const preflight = await http(app).options(`${parsedUrl.pathname}${parsedUrl.search}`);
    expect(preflight.status).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe('*');
    expect(preflight.headers['access-control-allow-methods']).toBe('PUT');
    expect(preflight.headers['access-control-allow-headers']).toBe('Content-Type');

    // Only accepted image content types pass.
    const wrongType = await putPhoto(upload!.url, TEST_PHOTO, 'application/pdf');
    expect(wrongType.status).toBe(415);
    expect(Problem.parse(wrongType.body).code).toBe('unsupported_media_type');

    const put = await putPhoto(upload!.url, TEST_PHOTO);
    expect(put.status).toBe(204);
    expect(put.headers['access-control-allow-origin']).toBe('*');
    const path = `${user.userId}/${recognition.id}`;
    expect(await storage.download(MEAL_PHOTO_BUCKET, path)).toEqual(TEST_PHOTO);

    // Not queued before the submit.
    expect((await work(user, recognition.id, 'nutrition-recognition-photo-de')).outcome).toBe('gone');
    expect((await submit(user, recognition.id)).body).toMatchObject({ status: 'pending' });
    expect((await submit(user, recognition.id)).status).toBe(202);

    // The recording holds the photo without its EXIF (GPS, camera, time) and comment: only that is sent.
    const { outcome, model } = await work(user, recognition.id, 'nutrition-recognition-photo-de');
    expect(outcome).toBe('ready');
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(await view(user, recognition.id)).toMatchObject({ status: 'ready', answerable: false, questions: [] });
    expect(await storage.download(MEAL_PHOTO_BUCKET, path)).toBeUndefined();

    // Replaying the still-unexpired upload URL after recognition finished is rejected and cannot recreate the photo.
    const latePut = await putPhoto(upload!.url, TEST_PHOTO);
    expect(latePut.status).toBe(409);
    expect(Problem.parse(latePut.body).code).toBe('already_exists');
    expect(await storage.download(MEAL_PHOTO_BUCKET, path)).toBeUndefined();
  });

  it('fails a photo recognition whose photo never arrived', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const { recognition } = AiRecognitionUpload.parse((await create(user, { photo: true, text: 'Pizza' })).body);
    await submit(user, recognition.id);
    const { outcome, model } = await work(user, recognition.id, 'nutrition-recognition-photo-de');
    expect(outcome).toBe('failed');
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(await view(user, recognition.id)).toMatchObject({ status: 'failed', error: 'photo_missing' });
  });

  /** A submitted photo recognition of `user`. */
  async function submittedPhoto(user: Session): Promise<{ id: string; path: string }> {
    const { recognition, upload } = AiRecognitionUpload.parse((await create(user, { photo: true })).body);
    const put = await putPhoto(upload!.url, TEST_PHOTO);
    expect(put.status).toBe(204);
    expect((await submit(user, recognition.id)).status).toBe(202);
    return { id: recognition.id, path: `${user.userId}/${recognition.id}` };
  }
  /** `storage`, counting downloads, failing the first `failures` of them as a Storage outage would. */
  const flakyStorage = (failures: number) => {
    const counts = { downloads: 0 };
    const wrapped: Storage = {
      ...storage,
      download: async (bucket, path) => {
        counts.downloads++;
        if (counts.downloads <= failures) throw new StorageError(503);
        return storage.download(bucket, path);
      },
    };
    return { storage: wrapped, counts };
  };
  const photoModel = () => replay(loadRecording('nutrition-recognition-photo-de', nutritionRecognitionPrompt));

  it('fails closed on a photo it cannot strip: nothing is sent, the photo is deleted', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const { recognition, upload } = AiRecognitionUpload.parse((await create(user, { photo: true })).body);
    // A JPEG whose scan runs to the end of the file, without EOI.
    const truncated = TEST_PHOTO.subarray(0, TEST_PHOTO.length - 2);
    const put = await putPhoto(upload!.url, truncated);
    expect(put.status).toBe(204);
    await submit(user, recognition.id);
    const model = photoModel();
    expect(await recognize({ db: worker, models: fixtureModels(model), storage }, user.userId, recognition.id)).toBe(
      'failed',
    );
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(await view(user, recognition.id)).toMatchObject({ status: 'failed', error: 'invalid_photo' });
    expect(await storage.download(MEAL_PHOTO_BUCKET, `${user.userId}/${recognition.id}`)).toBeUndefined();
  });

  it('deletes the photo unread when a consent was withdrawn before the run', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const { id, path } = await submittedPhoto(user);
    await setConsent(user, 'health_data', false);
    const { storage: counted, counts } = flakyStorage(0);
    const model = photoModel();
    expect(await recognize({ db: worker, models: fixtureModels(model), storage: counted }, user.userId, id)).toBe(
      'failed',
    );
    expect(counts.downloads).toBe(0);
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(await storage.download(MEAL_PHOTO_BUCKET, path)).toBeUndefined();
    const rows = await admin.execute(sql`select status, error from app.ai_recognitions where id = ${id}`);
    expect(rows.rows).toEqual([{ status: 'failed', error: 'consent_required' }]);
  });

  it('leaves a photo recognition pending through a Storage outage, and retries it', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const { id, path } = await submittedPhoto(user);
    const { storage: flaky } = flakyStorage(1);
    const model = photoModel();
    const deps = { db: worker, models: fixtureModels(model), storage: flaky };
    await expect(recognize(deps, user.userId, id)).rejects.toBeInstanceOf(StorageError);
    expect(await view(user, id)).toMatchObject({ status: 'pending' });
    expect(await storage.download(MEAL_PHOTO_BUCKET, path)).toEqual(TEST_PHOTO);
    expect(await recognize(deps, user.userId, id)).toBe('ready');
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it('sends a call once, however many runs claim it, and fails one whose run stopped', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const { id } = await createText(user);
    const model = replay(loadRecording('nutrition-recognition-de', nutritionRecognitionPrompt));
    const deps = { db: worker, models: fixtureModels(model), storage };
    const outcomes = await Promise.all([recognize(deps, user.userId, id), recognize(deps, user.userId, id)]);
    expect(outcomes.sort()).toEqual(['gone', 'ready']);
    expect(model.doGenerateCalls).toHaveLength(1);

    // A claim older than the lease: its run stopped, maybe after sending. It is failed, not sent again.
    const stopped = await createText(user);
    await admin.execute(
      sql`update app.ai_recognitions set claimed_at = now() - interval '11 minutes' where id = ${stopped.id}`,
    );
    const again = replay(loadRecording('nutrition-recognition-de', nutritionRecognitionPrompt));
    expect(await recognize({ ...deps, models: fixtureModels(again) }, user.userId, stopped.id)).toBe('gone');
    expect(again.doGenerateCalls).toHaveLength(0);
    expect(await view(user, stopped.id)).toMatchObject({ status: 'failed', error: 'internal_error' });
  });

  it('needs both consents, and sends nothing once one is withdrawn', async () => {
    const noAi = await newUser('health_data');
    const refused = await create(noAi, { text: 'Auflauf' });
    expect(refused.status).toBe(403);
    expect(Problem.parse(refused.body).code).toBe('ai_consent_required');

    for (const purpose of ['ai_nutrition', 'health_data'] as const) {
      const user = await newUser('health_data', 'ai_nutrition');
      const { id } = await createText(user);
      await setConsent(user, purpose, false);
      const { outcome, model } = await work(user, id, 'nutrition-recognition-de');
      expect(outcome).toBe('failed');
      expect(model.doGenerateCalls).toHaveLength(0);
      const rows = await admin.execute(sql`select status, error from app.ai_recognitions where id = ${id}`);
      expect(rows.rows).toEqual([{ status: 'failed', error: 'consent_required' }]);
    }
  });

  it('counts queued recognitions against the daily quota', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    for (let i = 0; i < QUOTA; i++) await createText(user);
    const res = await create(user, { text: 'Noch ein Auflauf' });
    expect(res.status).toBe(429);
    expect(Problem.parse(res.body).code).toBe('ai_quota_exceeded');
  });

  it('returns the same recognition for a retried create with the client’s id, without quota', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const other = await newUser('health_data', 'ai_nutrition');
    const id = crypto.randomUUID();
    const first = await create(user, { id, text: 'Auflauf' });
    expect(first.status).toBe(201);
    expect(AiRecognitionUpload.parse(first.body).recognition.id).toBe(id);
    // The quota is used up by the others; the replay needs none.
    for (let i = 1; i < QUOTA; i++) await createText(user);
    const again = await create(user, { id, text: 'Auflauf' });
    expect(again.status).toBe(201);
    expect(AiRecognitionUpload.parse(again.body).recognition.id).toBe(id);
    const rows = await admin.execute(
      sql`select count(*)::int as n from app.ai_recognitions where user_id = ${user.userId}`,
    );
    expect(rows.rows).toEqual([{ n: QUOTA }]);
    // Another body under the id, or another user's id, is refused.
    expect(Problem.parse((await create(user, { id, text: 'Pizza' })).body).code).toBe('already_exists');
    const taken = await create(other, { id, text: 'Auflauf' });
    expect(taken.status).toBe(409);
    expect(Problem.parse(taken.body).code).toBe('already_exists');

    // A photo recognition awaiting its upload gets a new upload URL on a retry.
    const photoId = crypto.randomUUID();
    const photoUser = await newUser('health_data', 'ai_nutrition');
    expect((await create(photoUser, { id: photoId, photo: true })).status).toBe(201);
    const retried = AiRecognitionUpload.parse((await create(photoUser, { id: photoId, photo: true })).body);
    expect(retried.recognition.status).toBe('awaiting_upload');
    expect(retried.upload?.url).toBeDefined();
  });

  it('replays an overlapping create that uses the last available quota slot', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    for (let i = 1; i < QUOTA; i++) await createText(user);
    const id = crypto.randomUUID();
    const body = { id, photo: true };
    const results = await Promise.all([create(user, body), create(user, { ...body, id: id.toUpperCase() })]);
    for (const result of results) {
      expect(result.status).toBe(201);
      expect(AiRecognitionUpload.parse(result.body).recognition.id).toBe(id);
    }
    const extra = await create(user, { text: 'Noch ein Auflauf' });
    expect(Problem.parse(extra.body).code).toBe('ai_quota_exceeded');
  });

  it('answers a retry without an upload URL only once the photo is in Storage', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const id = crypto.randomUUID();
    const first = AiRecognitionUpload.parse((await create(user, { id, photo: true })).body);
    // Storage outage on replay before the photo arrived: an outage to retry, not a sign to submit.
    const outage = await create(user, { id, photo: true }, storageDown);
    expect(outage.status).toBe(503);
    expect(Problem.parse(outage.body).code).toBe('storage_unavailable');

    const put = await putPhoto(first.upload!.url, TEST_PHOTO);
    expect(put.status).toBe(204);
    // Single-use without overwriting: a duplicate PUT gets 409 (what iOS treats as already uploaded).
    const again = await putPhoto(first.upload!.url, TEST_PHOTO.subarray(0, 10));
    expect(again.status).toBe(409);
    expect(Problem.parse(again.body).code).toBe('already_exists');
    expect(await storage.download(MEAL_PHOTO_BUCKET, `${user.userId}/${id}`)).toEqual(TEST_PHOTO);

    // Uploaded: the retry finds the photo in Storage and omits the upload URL so the client submits.
    const retried = AiRecognitionUpload.parse((await create(user, { id, photo: true })).body);
    expect(retried.recognition.status).toBe('awaiting_upload');
    expect(retried.upload).toBeUndefined();
    // If Storage is unreachable during replay, answer 503 rather than guessing.
    const retryOutage = await create(user, { id, photo: true }, storageDown);
    expect(retryOutage.status).toBe(503);
    expect(Problem.parse(retryOutage.body).code).toBe('storage_unavailable');
  });

  it('rejects photo uploads that are tampered, expired, oversized, unconsented, submitted or after account deletion', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const { recognition, upload } = AiRecognitionUpload.parse((await create(user, { photo: true })).body);
    const path = `${user.userId}/${recognition.id}`;
    const key = mealPhotoUploadKey(auth!.secretKey);

    // Tampered token, missing token, wrong recognition ID, expired token.
    expect((await putPhoto(`${upload!.url}x`, TEST_PHOTO)).status).toBe(401);
    const noToken = await http(app)
      .put(`/v1/ai/nutrition/recognitions/${recognition.id}/photo`)
      .set('content-type', 'image/jpeg')
      .send(Buffer.from(TEST_PHOTO));
    expect(noToken.status).toBe(401);
    const otherId = crypto.randomUUID();
    const wrongPath = upload!.url.replace(recognition.id, otherId);
    expect((await putPhoto(wrongPath, TEST_PHOTO)).status).toBe(401);
    const expiredToken = signMealPhotoUploadToken(key, {
      userId: user.userId,
      sessionId: user.sessionId,
      recognitionId: recognition.id,
      expiresAt: Math.floor(Date.now() / 1000) - 1,
    });
    expect((await putPhoto(mealPhotoUploadUrl(API_PUBLIC_URL, recognition.id, expiredToken), TEST_PHOTO)).status).toBe(
      401,
    );

    // Empty body and oversized body.
    expect((await putPhoto(upload!.url, new Uint8Array())).status).toBe(400);
    const tooLarge = await putPhoto(upload!.url, new Uint8Array(AI_RECOGNITION_MAX_PHOTO_BYTES + 1));
    expect(tooLarge.status).toBe(413);
    expect(Problem.parse(tooLarge.body).code).toBe('payload_too_large');

    // Consent withdrawal refuses the upload before writing to Storage.
    await setConsent(user, 'ai_nutrition', false);
    const noAiConsent = await putPhoto(upload!.url, TEST_PHOTO);
    expect(noAiConsent.status).toBe(403);
    expect(Problem.parse(noAiConsent.body).code).toBe('ai_consent_required');
    expect(await storage.download(MEAL_PHOTO_BUCKET, path)).toBeUndefined();
    await setConsent(user, 'ai_nutrition', true);

    // Submitting moves it past `awaiting_upload`: the upload link can no longer write a photo.
    expect((await submit(user, recognition.id)).status).toBe(202);
    const afterSubmit = await putPhoto(upload!.url, TEST_PHOTO);
    expect(afterSubmit.status).toBe(409);
    expect(Problem.parse(afterSubmit.body).code).toBe('already_exists');
    expect(await storage.download(MEAL_PHOTO_BUCKET, path)).toBeUndefined();

    // Account deletion refuses any still-valid upload link before writing to Storage.
    const deletingUser = await newUser('health_data', 'ai_nutrition');
    const createdForDelete = AiRecognitionUpload.parse((await create(deletingUser, { photo: true })).body);
    const deleteRes = await http(app)
      .delete('/v1/me')
      .set('authorization', bearer(deletingUser))
      .send({ confirmation: 'DELETE' });
    expect(deleteRes.status).toBe(202);
    const afterDelete = await putPhoto(createdForDelete.upload!.url, TEST_PHOTO);
    expect(afterDelete.status).toBe(401);
    expect(Problem.parse(afterDelete.body).code).toBe('device_revoked');
    expect(
      await storage.download(MEAL_PHOTO_BUCKET, `${deletingUser.userId}/${createdForDelete.recognition.id}`),
    ).toBeUndefined();
  });

  it('rechecks the token expiry after waiting for the recognition row', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const { recognition } = AiRecognitionUpload.parse((await create(user, { photo: true })).body);
    const expiresAt = Math.floor(Date.now() / 1000) + 2;
    const token = signMealPhotoUploadToken(mealPhotoUploadKey(auth!.secretKey), {
      userId: user.userId,
      sessionId: user.sessionId,
      recognitionId: recognition.id,
      expiresAt,
    });
    // Valid when the body arrives; expired by the time the row lock is free.
    const put = await whileRowLocked(
      recognition.id,
      sql`status = status`,
      () => putPhoto(mealPhotoUploadUrl(API_PUBLIC_URL, recognition.id, token), TEST_PHOTO),
      () => new Promise((resolve) => setTimeout(resolve, Math.max(0, expiresAt * 1000 - Date.now()) + 100)),
    );
    expect(put.status).toBe(401);
    expect(await storage.download(MEAL_PHOTO_BUCKET, `${user.userId}/${recognition.id}`)).toBeUndefined();
  });

  it('keeps the photo of a submit still in flight when the sweep runs past the deadline', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const { recognition, upload } = AiRecognitionUpload.parse((await create(user, { photo: true })).body);
    const path = `${user.userId}/${recognition.id}`;
    expect((await putPhoto(upload!.url, TEST_PHOTO)).status).toBe(204);
    // Committed: still awaiting its photo, past the deadline. In flight: the submit that began before it.
    await admin.execute(
      sql`update app.ai_recognitions
          set created_at = now() - make_interval(mins => ${RECOGNITION_SUBMIT_DEADLINE_MINUTES + 1})
          where id = ${recognition.id}`,
    );
    await whileRowLocked(recognition.id, sql`status = 'pending', requested_at = clock_timestamp()`, () =>
      sweepMealPhotos(worker, storage, failOnUserError),
    );
    expect(await storage.download(MEAL_PHOTO_BUCKET, path)).toEqual(TEST_PHOTO);
    expect((await view(user, recognition.id)).status).toBe('pending');
  });

  it('sweeps photos of finished, refining, expired recognitions and deleted accounts immediately, keeping active ones', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    // 1. Active awaiting_upload within deadline: kept.
    const awaitingRes = await create(user, { photo: true });
    expect(awaitingRes.status).toBe(201);
    const awaiting = AiRecognitionUpload.parse(awaitingRes.body).recognition;
    const awaitingPath = `${user.userId}/${awaiting.id}`;
    await storage.upload(MEAL_PHOTO_BUCKET, awaitingPath, TEST_PHOTO, 'image/jpeg');

    // 2. Active pending (first pass): kept.
    const pending = await submittedPhoto(user);

    // 3. Finished recognition with a photo recreated directly in Storage (as an older signed URL could): swept.
    const finished = await submittedPhoto(user);
    expect((await work(user, finished.id, 'nutrition-recognition-photo-de')).outcome).toBe('ready');
    await storage.upload(MEAL_PHOTO_BUCKET, finished.path, TEST_PHOTO, 'image/jpeg');

    // Separate user so the daily quota (QUOTA = 3) isn't exceeded.
    const secondUser = await newUser('health_data', 'ai_nutrition');

    // 4. Refining recognition (`pending` with answers): first pass already consumed its photo; recreated photo is swept.
    const refining = await submittedPhoto(secondUser);
    expect((await work(secondUser, refining.id, 'nutrition-recognition-photo-de')).outcome).toBe('ready');
    await admin.execute(
      sql`update app.ai_recognitions
          set status = 'pending', answers = '[{"questionId":"q1","answer":"Ja"}]'::jsonb, completed_at = null
          where id = ${refining.id}`,
    );
    await storage.upload(MEAL_PHOTO_BUCKET, refining.path, TEST_PHOTO, 'image/jpeg');

    // 5. Abandoned awaiting_upload past submission deadline: swept.
    const expiredRes = await create(secondUser, { photo: true });
    expect(expiredRes.status).toBe(201);
    const expired = AiRecognitionUpload.parse(expiredRes.body).recognition;
    const expiredPath = `${secondUser.userId}/${expired.id}`;
    await storage.upload(MEAL_PHOTO_BUCKET, expiredPath, TEST_PHOTO, 'image/jpeg');
    await admin.execute(
      sql`update app.ai_recognitions
          set created_at = now() - make_interval(mins => ${RECOGNITION_SUBMIT_DEADLINE_MINUTES + 1})
          where id = ${expired.id}`,
    );

    // 6. Account pending deletion with photos recreated directly in Storage (recognition + label): swept.
    const deleted = await newUser('health_data', 'ai_nutrition');
    const deletedRecRes = await create(deleted, { photo: true });
    expect(deletedRecRes.status).toBe(201);
    const deletedRec = AiRecognitionUpload.parse(deletedRecRes.body).recognition;
    const deletedPath = `${deleted.userId}/${deletedRec.id}`;
    const deletedLabelPath = labelPhotoPath(deleted.userId, crypto.randomUUID());
    await storage.upload(MEAL_PHOTO_BUCKET, deletedPath, TEST_PHOTO, 'image/jpeg');
    await storage.upload(MEAL_PHOTO_BUCKET, deletedLabelPath, TEST_PHOTO, 'image/jpeg');
    const del = await http(app).delete('/v1/me').set('authorization', bearer(deleted)).send({ confirmation: 'DELETE' });
    expect(del.status).toBe(202);

    await sweepMealPhotos(worker, storage, failOnUserError);

    expect(await storage.download(MEAL_PHOTO_BUCKET, awaitingPath)).toEqual(TEST_PHOTO);
    expect(await storage.download(MEAL_PHOTO_BUCKET, pending.path)).toEqual(TEST_PHOTO);
    expect(await storage.download(MEAL_PHOTO_BUCKET, finished.path)).toBeUndefined();
    expect(await storage.download(MEAL_PHOTO_BUCKET, refining.path)).toBeUndefined();
    expect(await storage.download(MEAL_PHOTO_BUCKET, expiredPath)).toBeUndefined();
    // Failed under its row lock, so a late submit can't queue it without its photo.
    expect(await view(secondUser, expired.id)).toMatchObject({ status: 'failed', error: 'upload_missing' });
    expect(await storage.download(MEAL_PHOTO_BUCKET, deletedPath)).toBeUndefined();
    expect(await storage.download(MEAL_PHOTO_BUCKET, deletedLabelPath)).toBeUndefined();
  });

  it('sweeps a photo whose aborted upload finished in Storage only after its recognition failed (#590)', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const { recognition } = AiRecognitionUpload.parse((await create(user, { photo: true, text: 'Pizza' })).body);
    // The upload was aborted (`503`), the client submitted anyway and the worker found no photo.
    await submit(user, recognition.id);
    expect((await work(user, recognition.id, 'nutrition-recognition-photo-de')).outcome).toBe('failed');
    // Then the aborted Storage write lands.
    const path = `${user.userId}/${recognition.id}`;
    await storage.upload(MEAL_PHOTO_BUCKET, path, TEST_PHOTO, 'image/jpeg');

    expect(await sweepMealPhotos(worker, storage, failOnUserError)).toBeGreaterThanOrEqual(1);
    expect(await storage.download(MEAL_PHOTO_BUCKET, path)).toBeUndefined();
    expect(await view(user, recognition.id)).toMatchObject({ status: 'failed', error: 'photo_missing' });
  });

  it('fails a first call still queued at the retention limit and removes its photo, unless a run holds it (#590)', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const queued = await submittedPhoto(user);
    const claimed = await submittedPhoto(user);
    const overAge = sql`now() - make_interval(hours => ${MEAL_PHOTO_RETENTION_HOURS}, mins => 1)`;
    await admin.execute(
      sql`update app.ai_recognitions set created_at = ${overAge} where id in (${queued.id}, ${claimed.id})`,
    );
    // A run claimed this one within its lease: it deletes the photo itself.
    await admin.execute(sql`update app.ai_recognitions set claimed_at = now() where id = ${claimed.id}`);

    await sweepMealPhotos(worker, storage, failOnUserError);

    expect(await storage.download(MEAL_PHOTO_BUCKET, queued.path)).toBeUndefined();
    expect(await view(user, queued.id)).toMatchObject({ status: 'failed', error: 'photo_missing' });
    expect(await storage.download(MEAL_PHOTO_BUCKET, claimed.path)).toEqual(TEST_PHOTO);
    expect(await view(user, claimed.id)).toMatchObject({ status: 'pending' });
    // A late worker finds nothing to send for the failed one.
    expect((await work(user, queued.id, 'nutrition-recognition-photo-de')).outcome).toBe('gone');
  });

  it('leaves a label photo a read holds to the next sweep (#590)', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const scanId = crypto.randomUUID();
    const path = labelPhotoPath(user.userId, scanId);
    await storage.upload(MEAL_PHOTO_BUCKET, path, TEST_PHOTO, 'image/jpeg');
    // Pending deletion: the sweep removes the account's label photos whatever their age.
    const del = await http(app).delete('/v1/me').set('authorization', bearer(user)).send({ confirmation: 'DELETE' });
    expect(del.status).toBe(202);

    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const holding = new Promise<void>((resolve) => (locked = resolve));
    const reader = admin.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${labelScanLock(user.userId, scanId)})`);
      locked();
      await released;
    });
    await holding;
    try {
      await sweepMealPhotos(worker, storage, failOnUserError);
      expect(await storage.download(MEAL_PHOTO_BUCKET, path)).toEqual(TEST_PHOTO);
    } finally {
      release();
      await reader;
    }
    await sweepMealPhotos(worker, storage, failOnUserError);
    expect(await storage.download(MEAL_PHOTO_BUCKET, path)).toBeUndefined();
  });

  it('goes on with the next user when one user’s photos fail to delete, and retries them on the next run (#590)', async () => {
    const failing = await newUser('health_data', 'ai_nutrition');
    const later = await newUser('health_data', 'ai_nutrition');
    const failingPath = labelPhotoPath(failing.userId, crypto.randomUUID());
    const laterPath = labelPhotoPath(later.userId, crypto.randomUUID());
    for (const path of [failingPath, laterPath])
      await storage.upload(MEAL_PHOTO_BUCKET, path, TEST_PHOTO, 'image/jpeg');
    for (const user of [failing, later]) {
      const del = await http(app).delete('/v1/me').set('authorization', bearer(user)).send({ confirmation: 'DELETE' });
      expect(del.status).toBe(202);
    }
    // Storage lists the failing user first, then refuses to delete their photos.
    const flaky: Storage = {
      ...storage,
      listAll: async (bucket) =>
        (await storage.listAll(bucket)).toSorted(
          (a, b) => Number(!a.path.startsWith(failing.userId)) - Number(!b.path.startsWith(failing.userId)),
        ),
      remove: async (bucket, paths) => {
        if (paths.some((path) => path.startsWith(failing.userId))) throw new Error('storage down');
        await storage.remove(bucket, paths);
      },
    };
    const errors: string[] = [];
    await sweepMealPhotos(worker, flaky, (userId) => errors.push(userId));

    expect(errors).toEqual([failing.userId]);
    expect(await storage.download(MEAL_PHOTO_BUCKET, laterPath)).toBeUndefined();
    expect(await storage.download(MEAL_PHOTO_BUCKET, failingPath)).toEqual(TEST_PHOTO);
    await sweepMealPhotos(worker, storage, failOnUserError);
    expect(await storage.download(MEAL_PHOTO_BUCKET, failingPath)).toBeUndefined();
  });

  it('releases an abandoned upload’s quota reservation at the submission deadline', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const abandonedId = crypto.randomUUID();
    const first = AiRecognitionUpload.parse((await create(user, { id: abandonedId, photo: true })).body);
    for (let i = 1; i < QUOTA; i++) await createText(user);

    // Quota is full while the abandoned upload is still before its deadline.
    expect(Problem.parse((await create(user, { text: 'Over quota' })).body).code).toBe('ai_quota_exceeded');
    await admin.execute(
      sql`update app.ai_recognitions
          set created_at = now() - make_interval(mins => ${RECOGNITION_SUBMIT_DEADLINE_MINUTES - 1})
          where id = ${abandonedId}`,
    );
    expect(Problem.parse((await create(user, { text: 'Still reserved' })).body).code).toBe('ai_quota_exceeded');

    // Right past the submission deadline, the reservation is released immediately.
    await admin.execute(
      sql`update app.ai_recognitions
          set created_at = now() - make_interval(mins => ${RECOGNITION_SUBMIT_DEADLINE_MINUTES + 1})
          where id = ${abandonedId}`,
    );
    expect((await create(user, { text: 'Slot freed at deadline' })).status).toBe(201);

    // Uploading or replaying the expired recognition cannot reactivate it.
    expect((await putPhoto(first.upload!.url, TEST_PHOTO)).status).toBe(401);
    expect(await storage.download(MEAL_PHOTO_BUCKET, `${user.userId}/${abandonedId}`)).toBeUndefined();
    const replayed = AiRecognitionUpload.parse((await create(user, { id: abandonedId, photo: true })).body);
    expect(replayed.recognition).toMatchObject({ status: 'failed', error: 'upload_missing' });
    expect(replayed.upload).toBeUndefined();
  });

  it('is its owner’s only, and unavailable without a provider', async () => {
    const owner = await newUser('health_data', 'ai_nutrition');
    const other = await newUser('health_data', 'ai_nutrition');
    const { id } = await createText(owner);
    expect((await get(other, id)).status).toBe(404);
    expect((await answer(other, id, [{ questionId: 'q1', answer: 'Ja' }])).status).toBe(404);
    const off = await create(owner, { text: 'Auflauf' }, unconfigured);
    expect(off.status).toBe(503);
    expect(Problem.parse(off.body).code).toBe('ai_unavailable');
    expect((await create(owner, {})).status).toBe(400);
  });
});
