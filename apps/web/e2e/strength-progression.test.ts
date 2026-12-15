// Progression suggestions and the AI generation page (task 2.11) end to end. The test API has no AI provider, so
// generation shows that it is unavailable; the generated-program flow is covered by the API's fixture tests.
import { randomUUID } from 'node:crypto';

import { consentVersions } from '@enduva/contracts';
import { describe, expect, it } from 'vitest';
import { stack, strengthApp } from './strength-app';

const app = strengthApp();

/** Barbell bench press (medium grip) of the exercise library, whose IDs each database assigns itself. */
async function benchPress(user: Parameters<typeof app.call>[0]): Promise<string> {
  const { items } = (await app.call(
    user,
    'GET',
    `/exercises?q=${encodeURIComponent('Bench Press - Medium Grip')}&locale=en`,
  )) as { items: { id: string; name: string }[] };
  return items.find((exercise) => exercise.name === 'Barbell Bench Press - Medium Grip')!.id;
}

describe.skipIf(stack === undefined)(`progression (local Supabase${stack ? '' : ': SKIPPED, not running'})`, () => {
  it('keeps suggestions with their saved occurrences after a draft reorder', async () => {
    const user = await app.newUser();
    const BENCH_PRESS = await benchPress(user);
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
      {
        name: 'Push',
        exercises: [
          { exerciseId: BENCH_PRESS, sets: [target, target] },
          { exerciseId: BENCH_PRESS, sets: [{ ...target, reps: 8, repsMax: 10 }] },
        ],
      },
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
    const rows = page.getByRole('list', { name: 'Exercises in this routine' }).getByRole('listitem');
    await rows
      .nth(1)
      .getByRole('button', { name: /^Move .* up$/ })
      .click();
    expect(await rows.first().getByLabel('Set 1: Reps', { exact: true }).inputValue()).toBe('8');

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
    await page.getByText('Exercises updated from your last workouts: 2.', { exact: false }).waitFor();
    await page.unroute('**/_serverFn/**');
    expect(await page.getByLabel('Name', { exact: true }).inputValue()).toBe('Push heavy');
    expect(await rows.first().getByLabel('Set 1: Weight (kg)').inputValue()).toBe('80');
    expect(await rows.first().getByLabel('Set 1: Reps', { exact: true }).inputValue()).toBe('9');
    expect(await rows.last().getByLabel('Set 1: Weight (kg)').inputValue()).toBe('82.5');
    expect(await rows.last().getByLabel('Set 2: Reps', { exact: true }).inputValue()).toBe('6');
    expect(errors).toEqual([]);
    await close();
  });

  it('offers AI generation from the routines and says when it is unavailable', async () => {
    const user = await app.newUser();
    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/strength/routines`);
    await page.getByRole('link', { name: 'Generate with AI' }).click();
    await page.getByRole('heading', { level: 1, name: 'Generate routines with AI' }).waitFor();
    await page.getByLabel('Training days per week').selectOption('4');
    await page.getByLabel('Kettlebell').check();
    await page.getByRole('button', { name: 'Generate' }).click();
    await page.getByText("AI generation isn't available right now.").waitFor();
    expect(errors).toEqual([]);
    await close();
  });
});
