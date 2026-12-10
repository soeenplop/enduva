// The exercise browser (task 2.4a) end to end: search the seeded library in English and German, filter, open a
// detail, and create, edit and delete a custom exercise.
import { describe, expect, it } from 'vitest';
import { stack, strengthApp } from './strength-app';

const app = strengthApp();

describe.skipIf(stack === undefined)(
  `exercise browser (local Supabase${stack ? '' : ': SKIPPED, not running'})`,
  () => {
    it('searches and filters the library and shows an exercise', async () => {
      const user = await app.newUser();
      const { page, errors, close } = await app.open(user);
      await page.goto(`${app.origin()}/strength`);
      await page.waitForURL('**/strength/workouts');
      await page.getByRole('navigation', { name: 'Strength' }).getByRole('link', { name: 'Exercises' }).click();
      await page.waitForURL('**/strength/exercises');
      await page.getByRole('heading', { level: 1, name: 'Exercises' }).waitFor();

      const results = page.getByRole('region', { name: 'Exercises' });
      const search = page.getByRole('search', { name: 'Search exercises' });
      await search.getByLabel('Name').fill('squat');
      await search.getByRole('button', { name: 'Search' }).click();
      await page.waitForURL('**/strength/exercises?q=squat');
      await results
        .getByRole('link', { name: /Barbell Squat/ })
        .first()
        .waitFor();

      // A filter applies at once and narrows the results to barbell exercises.
      await search.getByLabel('Equipment').selectOption('dumbbell');
      await page.waitForURL(/equipment=dumbbell/);
      await expect.poll(() => results.getByRole('link', { name: /Barbell Squat/ }).count()).toBe(0);
      await search.getByLabel('Equipment').selectOption('barbell');
      await page.waitForURL(/equipment=barbell/);

      await results
        .getByRole('link', { name: /Barbell Squat/ })
        .first()
        .click();
      await page.getByRole('heading', { level: 1, name: /Barbell Squat/ }).waitFor();
      await page.getByRole('heading', { name: 'Instructions' }).waitFor();
      expect(await page.getByRole('button', { name: 'Edit' }).count()).toBe(0);
      expect(errors).toEqual([]);
      await close();
    });

    it('finds German names in the German app', async () => {
      const user = await app.newUser();
      const { page, close } = await app.open(user, 'de-DE');
      await page.goto(`${app.origin()}/strength/exercises?q=kniebeuge`);
      const results = page.getByRole('region', { name: 'Übungen' });
      await results
        .getByRole('link', { name: /Kniebeuge/ })
        .first()
        .click();
      await page.getByRole('link', { name: 'Alle Übungen', exact: true }).waitFor();
      await page.reload();
      await page.getByRole('link', { name: 'Alle Übungen', exact: true }).waitFor();
      await close();
    });

    it('creates, edits and deletes a custom exercise', async () => {
      const user = await app.newUser();
      const { page, errors, close } = await app.open(user);
      await page.goto(`${app.origin()}/strength/exercises`);
      await page.getByRole('button', { name: 'New exercise' }).click();
      const form = page.getByRole('form', { name: 'New exercise' });
      await form.getByLabel('Name').fill('Hill lunge');
      await form.getByLabel('Equipment').selectOption('dumbbell');
      await form.getByRole('group', { name: 'Primary muscles' }).getByLabel('Glutes').check();
      let release = () => {};
      const response = new Promise<void>((resolve) => (release = resolve));
      await page.route('**/_serverFn/**', async (route) => {
        if (route.request().method() === 'POST') await response;
        await route.continue();
      });
      try {
        await form.getByRole('button', { name: 'Save' }).click();
        await expect.poll(() => form.getByRole('button', { name: 'Cancel' }).isDisabled()).toBe(true);
      } finally {
        release();
      }

      await page.getByRole('heading', { level: 1, name: 'Hill lunge' }).waitFor();
      await page.unroute('**/_serverFn/**');
      await page.getByText('Own').first().waitFor();
      await page.getByRole('button', { name: 'Edit' }).click();
      const edit = page.getByRole('form', { name: 'Edit exercise' });
      await edit.getByLabel('Name').fill('Hill lunge, walking');
      await edit.getByRole('group', { name: 'Secondary muscles' }).getByLabel('Quadriceps').check();
      await edit.getByRole('button', { name: 'Save' }).click();
      await page.getByRole('heading', { level: 1, name: 'Hill lunge, walking' }).waitFor();
      await page.getByText('Quadriceps').waitFor();

      // The list finds it, marked as the user's own.
      await page.goto(`${app.origin()}/strength/exercises?q=hill%20lunge`);
      const row = page.getByRole('region', { name: 'Exercises' }).getByRole('link', { name: /Hill lunge, walking/ });
      await row.getByText('Own').waitFor();
      await row.click();

      await page.getByRole('button', { name: 'Delete' }).click();
      await page.getByRole('button', { name: 'Delete for good' }).click();
      await page.waitForURL('**/strength/exercises');
      await page.goto(`${app.origin()}/strength/exercises?q=hill%20lunge`);
      await page.getByText('No exercises match.').waitFor();
      expect(errors).toEqual([]);
      await close();
    });
  },
);
