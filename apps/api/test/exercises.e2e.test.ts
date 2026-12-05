// Exercise library (task 2.1) against the LOCAL Supabase stack: the seeded library is searchable in de and en, and a
// custom exercise is its owner's alone (cross-tenant: another user gets 404 on read, edit and delete).
import { Exercise, ExerciseList, Problem } from '@enduva/contracts';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: exercises e2e tests need `db:start` + `db:reset`');

describe.skipIf(auth === undefined)('exercise library (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let a: Session;
  let b: Session;
  const created: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    app = await createTestApp(
      testEnv({
        DATABASE_URL: LOCAL_POOLER_URL,
        AUTH_ISSUER: auth.issuer,
        SUPABASE_URL: auth.issuer.replace(/\/auth\/v1$/, ''),
        SUPABASE_SECRET_KEY: auth.secretKey,
      }),
    );
    a = await createUser(auth);
    b = await createUser(auth);
    created.push(a.userId, b.userId);
  });

  afterAll(async () => {
    await app?.close();
    await Promise.allSettled(created.map((userId) => deleteUser(auth!, userId)));
  });

  const as = (user: Session) => ({
    get: (path: string) => http(app).get(path).set('authorization', `Bearer ${user.accessToken}`),
    post: (path: string, body: object) =>
      http(app).post(path).set('authorization', `Bearer ${user.accessToken}`).send(body),
    patch: (path: string, body: object) =>
      http(app).patch(path).set('authorization', `Bearer ${user.accessToken}`).send(body),
    delete: (path: string) => http(app).delete(path).set('authorization', `Bearer ${user.accessToken}`),
  });

  const list = async (user: Session, query: string) => {
    const res = await as(user).get(`/v1/exercises?${query}`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    return ExerciseList.parse(res.body);
  };

  it('searches the seeded library in German', async () => {
    const page = await list(a, 'q=kniebeuge&locale=de&limit=100');
    expect(page.items.length).toBeGreaterThan(10);
    expect(page.items.every((item) => item.locale === 'de' && !item.custom)).toBe(true);
    expect(page.items.map((item) => item.name)).toContain('Kniebeuge mit Langhantel');
  });

  it('searches the seeded library in English and filters by muscle and equipment', async () => {
    const page = await list(a, 'q=squat&locale=en&muscle=quadriceps&equipment=barbell&limit=100');
    expect(page.items.map((item) => item.name)).toContain('Barbell Squat');
    expect(page.items.every((item) => item.equipment === 'barbell' && item.primaryMuscles.includes('quadriceps'))).toBe(
      true,
    );
  });

  it('pages through the library and names it in the requested locale, matching names in any locale', async () => {
    const first = await list(a, 'limit=20');
    expect(first.items).toHaveLength(20);
    expect(first.nextOffset).toBe(20);
    const second = await list(a, 'limit=20&offset=20');
    expect(second.items[0]?.id).not.toBe(first.items[0]?.id);
    // An English search with German names.
    const page = await list(a, 'q=barbell%20squat&locale=de');
    expect(page.items.map((item) => item.name)).toContain('Kniebeuge mit Langhantel');
  });

  it('reads a library exercise with instructions, falling back to English ones', async () => {
    const squat = (await list(a, 'q=Kniebeuge%20mit%20Langhantel&locale=de')).items.find(
      (item) => item.name === 'Kniebeuge mit Langhantel',
    );
    const res = await as(a).get(`/v1/exercises/${squat!.id}?locale=de`);
    expect(res.status).toBe(200);
    const exercise = Exercise.parse(res.body);
    expect(exercise.name).toBe('Kniebeuge mit Langhantel');
    expect(exercise.instructions.length).toBeGreaterThan(0);
    // The library is read-only.
    expect((await as(a).patch(`/v1/exercises/${squat!.id}`, { name: 'Mine' })).status).toBe(404);
    expect((await as(a).delete(`/v1/exercises/${squat!.id}`)).status).toBe(404);
  });

  it('keeps a custom exercise private to its owner', async () => {
    const res = await as(a).post('/v1/exercises', {
      locale: 'de',
      name: 'Zercher-Ausfallschritt am Hang',
      type: 'weight_reps',
      equipment: 'barbell',
      primaryMuscles: ['quadriceps', 'glutes'],
    });
    expect(res.status).toBe(201);
    const exercise = Exercise.parse(res.body);
    expect(exercise).toMatchObject({ custom: true, locale: 'de', secondaryMuscles: [], mechanic: null });
    const path = `/v1/exercises/${exercise.id}`;

    // The owner finds it in either locale (its only name is German) and can read it.
    expect((await list(a, 'q=ausfallschritt%20am%20hang&locale=en')).items.map((item) => item.id)).toEqual([
      exercise.id,
    ]);
    expect((await as(a).get(path)).status).toBe(200);

    // Another user can't see, edit or delete it.
    expect((await list(b, 'q=ausfallschritt%20am%20hang')).items).toEqual([]);
    for (const res of [
      await as(b).get(path),
      await as(b).patch(path, { name: 'Taken over' }),
      await as(b).delete(path),
    ]) {
      expect(res.status).toBe(404);
      expect(Problem.parse(res.body).code).toBe('not_found');
    }

    // The owner edits and deletes it.
    const patched = await as(a).patch(path, { name: 'Zercher-Ausfallschritt', mechanic: 'compound' });
    expect(patched.status).toBe(200);
    expect(Exercise.parse(patched.body)).toMatchObject({ name: 'Zercher-Ausfallschritt', mechanic: 'compound' });
    expect((await as(a).delete(path)).status).toBe(204);
    expect((await as(a).get(path)).status).toBe(404);
  });

  it('refuses invalid bodies and queries', async () => {
    expect((await as(a).post('/v1/exercises', { locale: 'fr', name: 'x' })).status).toBe(400);
    expect(
      (
        await as(a).post('/v1/exercises', {
          locale: 'en',
          name: 'Duplicate muscles',
          type: 'weight_reps',
          equipment: 'none',
          primaryMuscles: ['chest', 'chest'],
        })
      ).status,
    ).toBe(400);
    expect((await as(a).get('/v1/exercises?muscle=wings')).status).toBe(400);
    expect((await as(a).get('/v1/exercises?unknown=1')).status).toBe(400);
  });
});
