// Combining logged foods into a dish afterwards (#675) end to end: select three of the day's foods, take the suggested
// name (the first food names, without the AI consent) and change it, and one dish entry replaces them with the day's
// totals unchanged.
import { consentVersions } from '@enduva/contracts';
import { describe, expect, it } from 'vitest';
import { stack, strengthApp } from './strength-app';

const app = strengthApp();
const DAY = '2026-12-03';

const food = (name: string, amount: number, energyKcal: number, meal = 'breakfast') => ({
  date: DAY,
  meal,
  foodSource: null,
  foodRef: null,
  name,
  amount,
  amountUnit: 'g',
  nutrients: { energyKcal },
  source: 'manual',
});

interface Day {
  entries: { name: string; meal: string; dishId: string | null; dishFraction: number | null }[];
  totals: { energyKcal: number };
}

describe.skipIf(stack === undefined)(
  `combining logged foods (local Supabase${stack ? '' : ': SKIPPED, not running'})`,
  () => {
    it('combines three foods into one dish entry and keeps the totals', async () => {
      const user = await app.newUser();
      await app.call(user, 'PUT', '/me/consents/health_data', {
        granted: true,
        consentVersion: consentVersions.health_data,
        source: 'web',
      });
      for (const entry of [
        food('Oats', 60, 223),
        food('Milk', 200, 128),
        food('Banana', 120, 107),
        food('Coffee', 250, 5, 'snack'),
      ])
        await app.call(user, 'POST', '/diary/entries', entry, 201);
      const before = (await app.call(user, 'GET', `/diary/days/${DAY}`)) as unknown as Day;

      const { page, errors, close } = await app.open(user);
      await page.goto(`${app.origin()}/nutrition?date=${DAY}`);
      await page.getByRole('region', { name: 'Breakfast' }).getByText('Banana').waitFor();
      await page.getByRole('button', { name: 'Combine into dish' }).click();
      for (const name of ['Oats', 'Milk', 'Banana'])
        await page.getByRole('checkbox', { name: `Select ${name}` }).check();
      const bar = page.getByRole('region', { name: 'Combine into dish' });
      await bar.getByText('3 selected').waitFor();
      await bar.getByRole('button', { name: 'Next' }).click();

      // Without the AI consent the name is the first foods'; the user changes it.
      const name = bar.getByLabel('Dish name');
      await expect.poll(() => name.inputValue()).toBe('Oats & Milk +1');
      await name.fill('Porridge');
      await bar.getByRole('button', { name: 'Combine', exact: true }).click();

      const breakfast = page.getByRole('region', { name: 'Breakfast' });
      await breakfast.getByText('Porridge').waitFor();
      await page.getByRole('region', { name: 'Day totals' }).getByText(`${before.totals.energyKcal} kcal`).waitFor();
      const after = (await app.call(user, 'GET', `/diary/days/${DAY}`)) as unknown as Day;
      expect(after.totals.energyKcal).toBe(before.totals.energyKcal);
      expect(after.entries.map((e) => [e.name, e.meal, e.dishFraction])).toEqual([
        ['Porridge', 'breakfast', 1],
        ['Coffee', 'snack', null],
      ]);
      expect(errors).toEqual([]);
      await close();
    });

    it('fixes the picks while naming, ignores Enter without a name and starts over on another day', async () => {
      const user = await app.newUser();
      await app.call(user, 'PUT', '/me/consents/health_data', {
        granted: true,
        consentVersion: consentVersions.health_data,
        source: 'web',
      });
      for (const entry of [food('Oats', 60, 223), food('Milk', 200, 128), food('Banana', 120, 107)])
        await app.call(user, 'POST', '/diary/entries', entry, 201);

      const { page, errors, close } = await app.open(user);
      await page.goto(`${app.origin()}/nutrition?date=${DAY}`);
      await page.getByRole('region', { name: 'Breakfast' }).getByText('Banana').waitFor();
      await page.getByRole('button', { name: 'Combine into dish' }).click();
      for (const name of ['Oats', 'Milk']) await page.getByRole('checkbox', { name: `Select ${name}` }).check();
      const bar = page.getByRole('region', { name: 'Combine into dish' });
      await bar.getByRole('button', { name: 'Next' }).click();

      // The naming step fixes the picks.
      const name = bar.getByLabel('Dish name');
      await expect.poll(() => name.inputValue()).toBe('Oats & Milk');
      for (const picked of ['Oats', 'Milk', 'Banana'])
        expect(await page.getByRole('checkbox', { name: `Select ${picked}` }).isDisabled()).toBe(true);

      // A blank name doesn't save, not even with Enter.
      await name.fill('   ');
      expect(await bar.getByRole('button', { name: 'Combine', exact: true }).isDisabled()).toBe(true);
      await name.press('Enter');
      await page.waitForTimeout(500);
      const day = (await app.call(user, 'GET', `/diary/days/${DAY}`)) as unknown as Day;
      expect(day.entries.map((e) => e.name)).toEqual(['Oats', 'Milk', 'Banana']);

      // Another day starts outside the select mode, and so does coming back.
      await page.getByRole('link', { name: 'Next day' }).click();
      await bar.waitFor({ state: 'detached' });
      await page.getByRole('link', { name: 'Previous day' }).click();
      await page.getByRole('region', { name: 'Breakfast' }).getByText('Banana').waitFor();
      await page.getByRole('button', { name: 'Combine into dish' }).waitFor();
      expect(await page.getByRole('checkbox').count()).toBe(0);
      expect(errors).toEqual([]);
      await close();
    });
  },
);
