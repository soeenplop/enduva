// Progression suggestions in the routine editor (task 2.11) end to end: from the last finished workout into the draft.
import { randomUUID } from 'node:crypto';

import { consentVersions } from '@enduva/contracts';
import { describe, expect, it } from 'vitest';
import { stack, strengthApp } from './strength-app';

const app = strengthApp();
const BENCH_PRESS = '227b0340-fc52-4817-8537-977b4a401c56';

describe.skipIf(stack === undefined)(`progression (local Supabase${stack ? '' : ': SKIPPED, not running'})`, () => {
  it('writes the suggestions from the last workout into the routine for review', async () => {
    const user = await app.newUser();
    await app.call(user, 'PUT', '/me/consents/health_data', {
      granted: true,
      consentVersion: consentVersions.health_data,
      source: 'web',
    });
    const target = { kind: 'normal', reps: 6, repsMax: 8, weightKg: 80 };
    const { id } = (await app.call(
      user,
      'POST',
      '/routines',
      { name: 'Push', exercises: [{ exerciseId: BENCH_PRESS, sets: [target, target] }] },
      201,
    )) as { id: string };
    const [w, e] = [randomUUID(), randomUUID()];
    const set = (sortOrder: number) => ({
      mutationId: randomUUID(),
      entity: 'workout_set',
      entityId: randomUUID(),
      op: 'upsert',
      payload: {
        workoutExerciseId: e,
        sortOrder,
        kind: 'normal',
        weightKg: 80,
        reps: 8,
        completedAt: '2026-11-20T17:10:00Z',
      },
    });
    const workout = {
      routineId: id,
      title: 'Push',
      startedAt: '2026-11-20T17:00:00Z',
      endedAt: '2026-11-20T18:00:00Z',
      timeZone: 'Europe/Berlin',
      source: 'web',
      recordingMode: 'none',
      healthkitSaveOwner: 'none',
    };
    await app.call(user, 'POST', '/sync/push', {
      mutations: [
        { mutationId: randomUUID(), entity: 'workout', entityId: w, op: 'upsert', payload: workout },
        {
          mutationId: randomUUID(),
          entity: 'workout_exercise',
          entityId: e,
          op: 'upsert',
          payload: { workoutId: w, exerciseId: BENCH_PRESS },
        },
        set(0),
        set(1),
      ],
    });

    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/strength/routines/${id}`);
    await page.getByRole('heading', { level: 1, name: 'Push' }).waitFor();
    // An edit made while the suggestions load stays.
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/_serverFn/**', async (route) => {
      await released;
      await route.continue();
    });
    await page.getByRole('button', { name: 'Suggest progression' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Push heavy');
    release();
    await page.getByText('Exercises updated from your last workouts: 1.', { exact: false }).waitFor();
    await page.unroute('**/_serverFn/**');
    expect(await page.getByLabel('Name', { exact: true }).inputValue()).toBe('Push heavy');
    expect(await page.getByLabel('Set 1: Weight (kg)').inputValue()).toBe('82.5');
    expect(await page.getByLabel('Set 2: Reps', { exact: true }).inputValue()).toBe('6');
    expect(errors).toEqual([]);
    await close();
  });
});
