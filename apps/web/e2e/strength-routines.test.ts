// The routine list (task 2.4c) and editor (task 2.4d) end to end: folders, a new routine with exercises and target
// sets, reordering by drag and drop and by keyboard, a superset, saving, and the conflict when a device saved meanwhile.
import type { Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { stack, strengthApp, type User } from './strength-app';

const app = strengthApp();

/** Adds the first search hit for `q` to the routine. */
async function addExercise(page: Page, q: string, name: string) {
  const add = page.getByRole('region', { name: 'Add exercise' });
  await add.getByLabel('Find exercise').fill(q);
  await add.getByRole('button', { name: 'Search' }).click();
  await add.getByRole('button', { name: `Add ${name}`, exact: true }).click();
}

const order = (page: Page) =>
  page.getByRole('list', { name: 'Exercises in this routine' }).locator(':scope > li h3').allTextContents();

const routines = async (user: User) =>
  (
    (await app.call(user, 'GET', '/routines')) as {
      items: {
        id: string;
        name: string;
        version: number;
        exercises: { supersetGroup: number | null; sets: unknown[] }[];
      }[];
    }
  ).items;

describe.skipIf(stack === undefined)(`routine list (local Supabase${stack ? '' : ': SKIPPED, not running'})`, () => {
  it('lists routines by folder and manages folders', async () => {
    const user = await app.newUser();
    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/strength/routines`);
    await page.getByText('No routines yet.', { exact: false }).waitFor();

    const name = page.getByLabel('New folder');
    await name.fill('Upper body');
    let release = () => {};
    const response = new Promise<void>((resolve) => (release = resolve));
    let submits = 0;
    await page.route('**/_serverFn/**', async (route) => {
      if (route.request().method() === 'POST') {
        submits++;
        await response;
      }
      await route.continue();
    });
    try {
      const add = page.getByRole('button', { name: 'Add folder' });
      await expect.poll(() => add.isEnabled()).toBe(true);
      await name.evaluate((input: HTMLInputElement) => {
        input.form?.requestSubmit();
        input.form?.requestSubmit();
      });
      await expect.poll(() => add.isDisabled()).toBe(true);
    } finally {
      release();
    }
    const upper = page.getByRole('region', { name: 'Upper body' });
    await upper.getByText('No routines in this folder.').waitFor();
    await page.unroute('**/_serverFn/**');
    expect(submits).toBe(1);
    await page.getByLabel('New folder').fill('Old plans');
    await page.getByRole('button', { name: 'Add folder' }).click();
    await page.getByRole('region', { name: 'Old plans' }).waitFor();

    // A device adds a routine to the folder and one without a folder.
    const { items } = (await app.call(user, 'GET', '/routine-folders')) as { items: { id: string; name: string }[] };
    const upperFolders = items.filter((f) => f.name === 'Upper body');
    expect(upperFolders).toHaveLength(1);
    const folderId = upperFolders[0]!.id;
    const exercise = { exerciseId: '00000000-0000-4000-8000-000000000001', sets: [] };
    await app.call(user, 'POST', '/routines', { name: 'Push day', folderId, exercises: [exercise, exercise] }, 201);
    await app.call(user, 'POST', '/routines', { name: 'Mobility', exercises: [] }, 201);
    await page.reload();
    await upper.getByRole('link', { name: /Push day/ }).waitFor();
    await upper.getByText('2 exercises').waitFor();
    await page.getByRole('region', { name: 'No folder' }).getByText('Mobility').waitFor();

    // Only an empty folder offers deletion.
    expect(await upper.getByRole('button', { name: 'Delete folder' }).count()).toBe(0);
    await page.getByRole('region', { name: 'Old plans' }).getByRole('button', { name: 'Delete folder' }).click();
    await expect.poll(() => page.getByRole('region', { name: 'Old plans' }).count()).toBe(0);
    expect(errors).toEqual([]);
    await close();
  });

  it('builds a routine in a folder, reorders exercises and links a superset', async () => {
    const user = await app.newUser();
    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/strength/routines`);
    await page.getByText('No routines yet.', { exact: false }).waitFor();
    await page.getByLabel('New folder').fill('Upper body');
    await page.getByRole('button', { name: 'Add folder' }).click();
    await page.getByRole('region', { name: 'Upper body' }).waitFor();

    await page.getByRole('link', { name: 'New routine' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Push day');
    await page.getByLabel('Folder').selectOption({ label: 'Upper body' });
    await addExercise(page, 'Barbell Bench Press - Medium Grip', 'Barbell Bench Press - Medium Grip');
    await addExercise(page, 'Barbell Squat', 'Barbell Squat');
    await addExercise(page, 'Dumbbell Flyes', 'Dumbbell Flyes');
    await expect
      .poll(() => order(page))
      .toEqual(['Barbell Bench Press - Medium Grip', 'Barbell Squat', 'Dumbbell Flyes']);

    // Tall enough that the drag needs no scrolling. Drag the flyes onto the first place; then move the squat down with the keyboard from its handle.
    await page.setViewportSize({ width: 1280, height: 2000 });
    await page
      .getByRole('button', { name: 'Reorder Dumbbell Flyes' })
      .dragTo(page.getByRole('listitem', { name: 'Barbell Bench Press - Medium Grip' }));
    await expect
      .poll(() => order(page))
      .toEqual(['Dumbbell Flyes', 'Barbell Bench Press - Medium Grip', 'Barbell Squat']);
    await page.getByRole('button', { name: 'Reorder Barbell Bench Press - Medium Grip' }).press('ArrowDown');
    await expect
      .poll(() => order(page))
      .toEqual(['Dumbbell Flyes', 'Barbell Squat', 'Barbell Bench Press - Medium Grip']);
    await page.getByText('Barbell Bench Press - Medium Grip moved to position 3 of 3.').waitFor({ state: 'attached' });

    // Flyes + squat as a superset; the squat gets a fourth set at 100 kg.
    const flyes = page.getByRole('listitem', { name: 'Dumbbell Flyes' });
    await flyes.getByLabel('Superset with next exercise').check();
    const squat = page.getByRole('listitem', { name: 'Barbell Squat' });
    await squat.getByRole('button', { name: 'Add set' }).click();
    await squat.getByLabel('Set 4: Weight (kg)').fill('100');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('heading', { level: 1, name: 'Push day' }).waitFor();
    await page.getByText('Saved.').waitFor();

    const [saved] = await routines(user);
    expect(saved).toMatchObject({ name: 'Push day', version: 1 });
    expect(saved!.exercises.map((e) => e.supersetGroup)).toEqual([0, 0, null]);
    expect(saved!.exercises.map((e) => e.sets.length)).toEqual([3, 4, 3]);

    await page.getByRole('link', { name: 'All routines' }).click();
    await page
      .getByRole('region', { name: 'Upper body' })
      .getByRole('link', { name: /Push day/ })
      .waitFor();
    expect(errors).toEqual([]);
    await close();
  });

  it('offers the latest version or overwriting when a device saved meanwhile', async () => {
    const user = await app.newUser();
    const created = (await app.call(user, 'POST', '/routines', { name: 'Legs', exercises: [] }, 201)) as { id: string };
    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/strength/routines/${created.id}`);
    await page.getByRole('heading', { level: 1, name: 'Legs' }).waitFor();

    // A device renames it to "Legs A" (version 2) while the page still edits version 1.
    await fetchReplace(user, created.id, 1, 'Legs A');
    await page.getByLabel('Name', { exact: true }).fill('Leg day');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByText('This routine was changed elsewhere since you opened it.').waitFor();
    await page.getByRole('button', { name: 'Load latest version' }).click();
    await expect.poll(() => page.getByLabel('Name', { exact: true }).inputValue()).toBe('Legs A');

    await fetchReplace(user, created.id, 2, 'Legs B');
    await page.getByLabel('Name', { exact: true }).fill('Leg day');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('button', { name: 'Save my changes anyway' }).click();
    await page.getByText('Saved.').waitFor();
    expect(await routines(user)).toMatchObject([{ name: 'Leg day', version: 4 }]);

    await page.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Delete for good' }).click();
    await page.waitForURL('**/strength/routines');
    expect(await routines(user)).toEqual([]);
    expect(errors).toEqual([]);
    await close();
  });
});

/** A device's save: the whole routine at `version`. */
async function fetchReplace(user: User, id: string, version: number, name: string) {
  const res = await fetch(`${app.apiUrl()}/v1/routines/${id}`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${user.accessToken}`,
      'content-type': 'application/json',
      'if-match': `"${version}"`,
    },
    body: JSON.stringify({ name, exercises: [] }),
  });
  expect(res.status).toBe(200);
}
