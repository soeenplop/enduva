// The workout history (task 2.4e) end to end: workouts logged by a device (sync push) in the list and in detail with
// sets, volume and estimated 1RM, the AI analysis section (#520), the consent hint, and deleting a workout.
import { randomUUID } from 'node:crypto';
import { consentVersions } from '@enduva/contracts';
import { describe, expect, it } from 'vitest';
import { stack, strengthApp, type User } from './strength-app';

const app = strengthApp();

const consent = (user: User, granted: boolean) =>
  app.call(
    user,
    'PUT',
    '/me/consents/health_data',
    granted ? { granted, consentVersion: consentVersions.health_data, source: 'web' } : { granted, source: 'web' },
  );

/** The id of a library exercise found by its English name. */
async function exerciseId(user: User, name: string) {
  const { items } = (await app.call(user, 'GET', `/exercises?locale=en&q=${encodeURIComponent(name)}`)) as {
    items: { id: string; name: string }[];
  };
  return items.find((item) => item.name === name)!.id;
}

/** A finished workout with a bench press superset with flyes, as a Watch would push it. */
async function logWorkout(user: User, title: string, startedAt: Date) {
  const [bench, flyes] = [
    await exerciseId(user, 'Barbell Bench Press - Medium Grip'),
    await exerciseId(user, 'Dumbbell Flyes'),
  ];
  const workoutId = randomUUID();
  const done = new Date(startedAt.getTime() + 60_000).toISOString();
  const mutation = (entity: string, payload: object, entityId = randomUUID()) => ({
    mutationId: randomUUID(),
    entity,
    entityId,
    op: 'upsert',
    payload,
  });
  const set = (workoutExerciseId: string, sortOrder: number, kind: string, weightKg: number, reps: number) =>
    mutation('workout_set', {
      workoutExerciseId,
      sortOrder,
      kind,
      weightKg,
      reps,
      durationS: null,
      distanceM: null,
      rpe: kind === 'warmup' ? null : 8,
      rir: null,
      completedAt: done,
    });
  const [e1, e2] = [randomUUID(), randomUUID()];
  const mutations = [
    mutation(
      'workout',
      {
        routineId: null,
        title,
        startedAt: startedAt.toISOString(),
        endedAt: new Date(startedAt.getTime() + 45 * 60_000).toISOString(),
        timeZone: 'Europe/Berlin',
        notes: null,
        source: 'watch',
        recordingMode: 'watch_only',
        healthkitSaveOwner: 'watch',
        healthkitStatus: 'saved',
        healthkitWorkoutUuid: null,
        avgHeartRate: null,
        maxHeartRate: null,
        energyKcal: null,
        rpe: null,
      },
      workoutId,
    ),
    mutation('workout_exercise', { workoutId, exerciseId: bench, sortOrder: 0, supersetGroup: 0 }, e1),
    mutation('workout_exercise', { workoutId, exerciseId: flyes, sortOrder: 1, supersetGroup: 0 }, e2),
    set(e1, 0, 'warmup', 40, 10),
    set(e1, 1, 'normal', 100, 5),
    set(e1, 2, 'normal', 90, 8),
    set(e2, 0, 'normal', 20, 12),
  ];
  const { results } = (await app.call(user, 'POST', '/sync/push', { mutations })) as { results: { status: string }[] };
  expect(results.every((r) => r.status === 'applied')).toBe(true);
  return workoutId;
}

describe.skipIf(stack === undefined)(`workout history (local Supabase${stack ? '' : ': SKIPPED, not running'})`, () => {
  it('lists workouts and shows one with its sets, volume and estimated 1RM', async () => {
    const user = await app.newUser();
    await consent(user, true);
    await logWorkout(user, 'Old push', new Date(Date.now() - 7 * 86_400_000));
    await logWorkout(user, 'Push A', new Date(Date.now() - 3_600_000));
    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/strength`);
    await page.waitForURL('**/strength/workouts');
    const list = page.getByRole('region', { name: 'Workout history' });
    const rows = list.getByRole('link');
    await expect
      .poll(() => rows.allTextContents())
      .toEqual([expect.stringMatching(/^Push A.*2 exercises · 4 sets · 45:00$/), expect.stringMatching(/^Old push/)]);
    expect(await page.getByText('Workouts are health data.', { exact: false }).count()).toBe(0);

    await list.getByRole('link', { name: /Push A/ }).click();
    await page.getByRole('heading', { level: 1, name: 'Push A' }).waitFor();
    // Volume of the working sets only: 100×5 + 90×8 + 20×12 = 1,460 kg.
    await page.getByText('1,460 kg').waitFor();
    const bench = page.getByRole('region', { name: 'Barbell Bench Press - Medium Grip' });
    await bench.getByText('Superset').waitFor();
    expect(await bench.getByRole('row').count()).toBe(4);
    await bench.getByText('Warm-up').waitFor();
    // Epley on 100 kg × 5: 116.7 kg.
    await bench.getByText('Volume 1,220 kg · est. 1RM 117 kg').waitFor();
    // No AI provider here: the analysis section (#520) says so quietly.
    const analysis = page.getByRole('region', { name: 'AI analysis' });
    await analysis.getByText("AI analysis isn't available right now.").waitFor();
    expect(errors).toEqual([]);
    await close();
  });

  it('shows an exercise’s records and progress charts (task 2.10)', async () => {
    const user = await app.newUser();
    await consent(user, true);
    const older = await logWorkout(user, 'Old push', new Date(Date.now() - 7 * 86_400_000));
    await logWorkout(user, 'Push A', new Date(Date.now() - 3_600_000));
    const bench = await exerciseId(user, 'Barbell Bench Press - Medium Grip');
    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/strength/exercises/${bench}`);
    const progress = page.getByRole('region', { name: 'Progress' });
    const record = (name: string) => progress.locator('[data-record]').filter({ hasText: name });
    // Working sets 100×5 and 90×8 in each workout; the first one achieved every record.
    await record('Heaviest weight').getByText('100 kg').waitFor();
    await record('Estimated 1RM').getByText('117 kg').waitFor();
    await record('Best set volume').getByText('720 kg').waitFor();
    await record('Most reps').getByText('8 reps').waitFor();
    const chart = progress.getByRole('img', { name: /^Estimated 1RM per workout: 2 workouts/ });
    expect(await chart.getAttribute('aria-label')).toContain('latest 117 kg');
    await progress.getByRole('img', { name: /^Volume per workout: 2 workouts.*latest 1,220 kg/ }).waitFor();
    await record('Heaviest weight').getByRole('link').click();
    await page.waitForURL(`**/strength/workouts/${older}`);
    expect(errors).toEqual([]);
    await close();
  });

  it('hides the history without the consent, but lists each workout by start time to delete it', async () => {
    const user = await app.newUser();
    await consent(user, true);
    await logWorkout(user, 'Push B', new Date(Date.now() - 3_600_000));
    await consent(user, false);
    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/strength/workouts`);
    await page.getByText('Workouts are health data.', { exact: false }).waitFor();
    const index = page.getByRole('region', { name: 'Workouts by start time' });
    await index.getByRole('link').first().click();
    await page.getByText('this workout is hidden', { exact: false }).waitFor();
    expect(await page.getByText('Push B').count()).toBe(0);
    expect(await page.getByRole('link', { name: 'Manage consent' }).first().getAttribute('href')).toBe(
      '/profile#consent-title',
    );
    await page.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Delete for good' }).click();
    await page.waitForURL('**/strength/workouts');
    await page
      .getByRole('region', { name: 'Workouts by start time' })
      .getByText('No workouts yet.', { exact: false })
      .waitFor();
    expect(errors).toEqual([]);
    await close();
  });
});
