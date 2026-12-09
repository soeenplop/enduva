// AI food recognition (task 3.8a) against the LOCAL Supabase stack with Storage: a description is recognised by the
// worker's step (`recognize`) from a recorded fixture in the user's language ("Auflauf" → a question about cheese),
// the answers refine the grams; a photo goes through the signed upload into the private `meal-photos` bucket, is sent
// once and deleted; consent, quota and ownership are enforced, and nothing is sent once a consent is withdrawn.
import { AiRecognition, AiRecognitionUpload, type ConsentPurpose, consentVersions, Problem } from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MEAL_PHOTO_BUCKET, recognize } from '../src/ai/nutrition/recognition.js';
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
const QUOTA = 3;

describe.skipIf(auth === undefined)('AI food recognition (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let unconfigured: NestExpressApplication;
  /** Storage refuses every signed upload URL, as in an outage. */
  let signingDown: NestExpressApplication;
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
    });
    // The API never calls the model; it only needs to know AI is configured.
    const models = fixtureModels(replay(loadRecording('nutrition-recognition-de', nutritionRecognitionPrompt)));
    app = await createTestApp(env, { models });
    unconfigured = await createTestApp(env);
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    worker = createDatabase({ connectionString: WORKER_URL, max: 2 });
    storage = supabaseStorage(supabaseUrl, auth.secretKey);
    signingDown = await createTestApp(env, {
      models,
      storage: { ...storage, signUpload: () => Promise.reject(new StorageError(503)) },
    });
  });

  afterAll(async () => {
    await Promise.all([app?.close(), unconfigured?.close(), signingDown?.close()]);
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
    expect(first).toMatchObject({ status: 'ready', locale: 'de', prompt: 'nutrition-recognition@1', refined: false });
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
      prompt: 'nutrition-refinement@1',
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
      { feature: 'nutrition_recognition', prompt: 'nutrition-recognition@1' },
      { feature: 'nutrition_recognition', prompt: 'nutrition-refinement@1' },
    ]);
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

  it('takes a photo through the signed upload, sends it once and deletes it', async () => {
    const user = await newUser('health_data', 'ai_nutrition');
    const res = await create(user, { photo: true });
    expect(res.status).toBe(201);
    const { recognition, upload } = AiRecognitionUpload.parse(res.body);
    expect(recognition).toMatchObject({ status: 'awaiting_upload', source: 'ai_photo', text: null });
    expect(upload!.contentTypes).toEqual(['image/jpeg', 'image/png', 'image/webp']);
    // The bucket takes images only.
    const wrongType = await fetch(upload!.url, {
      method: 'PUT',
      body: TEST_PHOTO,
      headers: { 'content-type': 'application/pdf' },
    });
    expect(wrongType.ok).toBe(false);
    const put = await fetch(upload!.url, {
      method: 'PUT',
      body: TEST_PHOTO,
      headers: { 'content-type': 'image/jpeg' },
    });
    expect(put.status).toBe(200);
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
    const put = await fetch(upload!.url, {
      method: 'PUT',
      body: TEST_PHOTO,
      headers: { 'content-type': 'image/jpeg' },
    });
    expect(put.status).toBe(200);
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
    const put = await fetch(upload!.url, {
      method: 'PUT',
      body: truncated,
      headers: { 'content-type': 'image/jpeg' },
    });
    expect(put.status).toBe(200);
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
    // Signing fails before the photo arrived: an outage to retry, not a sign to submit.
    const outage = await create(user, { id, photo: true }, signingDown);
    expect(outage.status).toBe(503);
    expect(Problem.parse(outage.body).code).toBe('storage_unavailable');

    const put = await fetch(first.upload!.url, {
      method: 'PUT',
      body: TEST_PHOTO,
      headers: { 'content-type': 'image/jpeg' },
    });
    expect(put.status).toBe(200);
    const again = await fetch(first.upload!.url, {
      method: 'PUT',
      body: TEST_PHOTO,
      headers: { 'content-type': 'image/jpeg' },
    });
    // What iOS takes as "uploaded by an attempt whose answer was lost".
    expect(again.status).toBe(400);
    expect(await again.json()).toMatchObject({ error: 'Duplicate' });
    // Uploaded: Storage refuses a second URL, and the retry goes on to submit.
    for (const on of [app, signingDown]) {
      const retried = AiRecognitionUpload.parse((await create(user, { id, photo: true }, on)).body);
      expect(retried.recognition.status).toBe('awaiting_upload');
      expect(retried.upload).toBeUndefined();
    }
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
