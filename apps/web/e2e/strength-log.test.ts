// Web workout logging (task 2.5) end to end: start from a routine, log sets with the rest timer, keep the workout over
// a reload, add an exercise, finish, and find it in the sync feed the iPhone pulls. Without the consent nothing is
// stored and the workout stays in the browser.
import { consentVersions } from '@enduva/contracts';
import { describe, expect, it } from 'vitest';
import { stack, strengthApp, type User } from './strength-app';

const app = strengthApp();

const BENCH = 'Barbell Bench Press - Medium Grip';
const FLYES = 'Dumbbell Flyes';

async function exerciseId(user: User, name: string) {
  const { items } = (await app.call(user, 'GET', `/exercises?locale=en&q=${encodeURIComponent(name)}`)) as {
    items: { id: string; name: string }[];
  };
  return items.find((item) => item.name === name)!.id;
}

interface Change {
  entity: string;
  id: string;
  deleted: boolean;
  data: Record<string, unknown> | null;
}

/** Everything a fresh device would pull. */
async function pullAll(user: User) {
  const changes: Change[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = (await app.call(user, 'GET', `/sync/pull${cursor ? `?cursor=${cursor}` : ''}`)) as {
      changes: Change[];
      cursor: string;
      hasMore: boolean;
    };
    changes.push(...page.changes);
    cursor = encodeURIComponent(page.cursor);
    if (!page.hasMore) return changes;
  }
}

describe.skipIf(stack === undefined)(`workout logging (local Supabase${stack ? '' : ': SKIPPED, not running'})`, () => {
  it('logs a workout from a routine and syncs it like the iPhone', async () => {
    const user = await app.newUser();
    await app.call(user, 'PUT', '/me/consents/health_data', {
      granted: true,
      consentVersion: consentVersions.health_data,
      source: 'web',
    });
    const bench = await exerciseId(user, BENCH);
    const flyesId = await exerciseId(user, FLYES);
    const sets = [
      { kind: 'warmup', weightKg: 40, reps: 10 },
      { kind: 'normal', weightKg: 100, reps: 5 },
    ];
    const { id: routineId } = (await app.call(
      user,
      'POST',
      '/routines',
      { name: 'Push day', exercises: [{ exerciseId: bench, restS: 60, sets }] },
      201,
    )) as { id: string };

    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/strength/workouts`);
    await page.getByRole('link', { name: 'Log workout' }).click();
    await page.getByRole('button', { name: 'Start Push day' }).click();

    // Checking a set off starts the routine's rest; it can be moved and skipped.
    const benchCard = page.getByRole('region', { name: BENCH });
    await benchCard.getByLabel('Set 1 done').check();
    const timer = page.getByRole('timer');
    await expect.poll(() => timer.textContent()).toMatch(/^Rest (0:5\d|1:00)$/);
    await page.getByRole('button', { name: '+15 s' }).click();
    await expect.poll(() => timer.textContent()).toMatch(/^Rest 1:1\d/);
    await page.getByRole('button', { name: 'Skip rest' }).click();
    expect(await timer.count()).toBe(0);
    await benchCard.getByLabel('Set 2 weight (kg)').fill('102.5');
    await benchCard.getByLabel('Set 2 done').check();

    // The workout in progress survives a reload.
    await page.reload();
    await expect.poll(() => benchCard.getByLabel('Set 2 weight (kg)').inputValue()).toBe('102.5');
    expect(await benchCard.getByLabel('Set 2 done').isChecked()).toBe(true);

    const add = page.getByRole('region', { name: 'Add exercise' });
    await add.getByLabel('Find exercise').fill('flyes');
    await add.getByRole('button', { name: 'Search' }).click();
    await add.getByRole('button', { name: `Add ${FLYES}`, exact: true }).click();
    const flyes = page.getByRole('region', { name: FLYES });
    await flyes.getByLabel('Set 1 weight (kg)').fill('20');
    await flyes.getByLabel('Set 1 reps').fill('12');
    await flyes.getByLabel('Set 1 done').check();
    await flyes.getByRole('button', { name: 'Add set' }).click();
    expect(await flyes.getByLabel('Set 2 reps').inputValue()).toBe('12');
    await flyes.getByRole('button', { name: 'Remove set 2' }).click();

    await page.getByRole('button', { name: 'Finish workout' }).click();
    await page.waitForURL(/\/strength\/workouts\/[0-9a-f-]{36}$/);
    const workoutId = page.url().split('/').at(-1)!;
    await page.getByRole('heading', { level: 1, name: 'Push day' }).waitFor();
    expect(await page.getByRole('region', { name: BENCH }).getByRole('row').count()).toBe(3);
    await page.getByRole('region', { name: FLYES }).getByText('Volume 240 kg', { exact: false }).waitFor();

    // What the iPhone pulls: the workout from the web, its exercises in order and the sets.
    const changes = (await pullAll(user)).filter((c) => !c.deleted);
    const workout = changes.find((c) => c.entity === 'workout');
    expect(workout).toMatchObject({ id: workoutId, data: { source: 'web', routineId, title: 'Push day' } });
    expect(workout!.data!['endedAt']).not.toBeNull();
    // The feed's order within one push isn't the creation order: sort by `sortOrder`.
    const bySortOrder = (a: Change, b: Change) => Number(a.data!['sortOrder']) - Number(b.data!['sortOrder']);
    const exercises = changes.filter((c) => c.entity === 'workout_exercise').sort(bySortOrder);
    expect(exercises.map((e) => [e.data!['workoutId'], e.data!['sortOrder'], e.data!['exerciseId']])).toEqual([
      [workoutId, 0, bench],
      [workoutId, 1, flyesId],
    ]);
    // Each set belongs to its exercise, in order.
    const pulledSets = changes.filter((c) => c.entity === 'workout_set');
    const setsOf = (parent: Change) =>
      pulledSets
        .filter((s) => s.data!['workoutExerciseId'] === parent.id)
        .sort(bySortOrder)
        .map((s) => [
          s.data!['sortOrder'],
          s.data!['kind'],
          s.data!['weightKg'],
          s.data!['reps'],
          s.data!['completedAt'] !== null,
        ]);
    expect(exercises.map(setsOf)).toEqual([
      [
        [0, 'warmup', 40, 10, true],
        [1, 'normal', 102.5, 5, true],
      ],
      [[0, 'normal', 20, 12, true]],
    ]);
    expect(pulledSets).toHaveLength(3);

    // Finished workouts leave the browser: the next visit starts fresh.
    await page.goto(`${app.origin()}/strength/log`);
    await page.getByRole('button', { name: 'Start empty workout' }).waitFor();
    expect(errors).toEqual([]);
    await close();
  });

  it('keeps the workout in the browser when the consent is missing', async () => {
    const user = await app.newUser();
    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/strength/log`);
    await page.getByRole('button', { name: 'Start empty workout' }).click();
    await page.getByRole('button', { name: 'Finish workout' }).click();
    await page.getByRole('alert').getByText('Not saved', { exact: false }).waitFor();
    expect(await app.call(user, 'GET', '/workouts/index')).toMatchObject({ items: [] });

    await page.getByRole('button', { name: 'Discard workout' }).click();
    await page.getByRole('button', { name: 'Discard for good' }).click();
    await page.getByRole('button', { name: 'Start empty workout' }).waitFor();
    expect(errors).toEqual([]);
    await close();
  });

  it('starts rest at the configured second and leaves zero rest hidden', async () => {
    const user = await app.newUser();
    const bench = await exerciseId(user, BENCH);
    const flyes = await exerciseId(user, FLYES);
    await app.call(
      user,
      'POST',
      '/routines',
      {
        name: 'Rest timing',
        exercises: [60, 0].map((restS, i) => ({
          exerciseId: i === 0 ? bench : flyes,
          restS,
          sets: [{ kind: 'normal', reps: 5 }],
        })),
      },
      201,
    );
    const { page, close } = await app.open(user);
    await page.goto(`${app.origin()}/strength/log`);
    await page.getByRole('button', { name: 'Start Rest timing' }).click();

    const startRest = (exercise: string) =>
      page
        .getByRole('region', { name: exercise })
        .getByLabel('Set 1 done')
        .evaluate(async (checkbox: HTMLInputElement) => {
          // Make a second clock read during this click observably later.
          const now = Date.now;
          let time = now();
          Date.now = () => time++;
          try {
            checkbox.click();
            await Promise.resolve();
            return document.querySelector('[role="timer"]')?.textContent ?? null;
          } finally {
            Date.now = now;
          }
        });

    expect(await startRest(BENCH)).toBe('Rest 1:00');
    expect(await startRest(FLYES)).toBeNull();
    await close();
  });
});
