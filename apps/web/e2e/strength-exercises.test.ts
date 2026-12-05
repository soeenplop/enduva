// The exercise browser (task 2.4a) end to end: search the seeded library in English and German, filter, open a
// detail.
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
        .waitFor();
      await close();
    });
  },
);
