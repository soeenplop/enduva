// Recipes and dishes (task 3.9) end to end, against the API and the BLS fixtures of supabase/seeds: create a recipe
// from the catalog, cook it and log ¾ into a meal, add the rest from the leftovers on another day, and adjust a dish
// while logging and save the change back to its recipe.
import { consentVersions } from '@enduva/contracts';
import { describe, expect, it } from 'vitest';
import { stack, strengthApp, type User } from './strength-app';

const app = strengthApp();
const DAY = '2026-12-01';
const NEXT_DAY = '2026-12-02';

async function consent(user: User) {
  await app.call(user, 'PUT', '/me/consents/health_data', {
    granted: true,
    consentVersion: consentVersions.health_data,
    source: 'web',
  });
}

interface Dish {
  id: string;
  version: number;
  remainingFraction: number;
  ingredients: { name: string; amount: number }[];
  recipeId: string | null;
}

const ingredient = (name: string, amount: number, energyKcal: number) => ({
  foodSource: null,
  foodRef: null,
  name,
  amount,
  amountUnit: 'g',
  nutrients: { energyKcal },
});

describe.skipIf(stack === undefined)(
  `recipes and dishes (local Supabase${stack ? '' : ': SKIPPED, not running'})`,
  () => {
    it('creates a recipe, cooks it, logs ¾ into a meal and adds the rest on another day', async () => {
      const user = await app.newUser();
      await consent(user);
      const { page, errors, close } = await app.open(user);
      await page.goto(`${app.origin()}/nutrition/recipes`);
      await page.getByRole('heading', { level: 1, name: 'Recipes' }).waitFor();
      await page.getByRole('link', { name: 'New recipe' }).click();
      await page.getByRole('heading', { level: 1, name: 'New recipe' }).waitFor();

      await page.getByLabel('Name', { exact: true }).fill('Bread pudding');
      await page.getByLabel('Servings (optional)').fill('4');
      const search = page.getByRole('search', { name: 'Search ingredients' });
      await search.getByLabel('Add ingredient').fill('whole grain bread');
      await search.getByRole('button', { name: 'Search' }).click();
      const hit = page.getByRole('list', { name: 'Matching foods' }).getByRole('button').first();
      await expect.poll(() => hit.textContent()).toMatch(/^Wholemeal bread/);
      await hit.click();
      const amount = page.getByLabel(/^Amount of Wholemeal bread/);
      await amount.fill('400');
      await page.getByRole('button', { name: 'Save recipe' }).click();
      await page.getByRole('heading', { level: 1, name: 'Bread pudding' }).waitFor();

      // Cook from adding to dinner, then log ¾ of the dish.
      await page.goto(`${app.origin()}/nutrition/add?date=${DAY}&meal=dinner`);
      await page
        .getByRole('region', { name: 'Recipes' })
        .getByRole('link', { name: /Bread pudding/ })
        .click();
      await page.getByRole('button', { name: 'Cook and log' }).click();
      await page.getByRole('heading', { level: 1, name: 'Bread pudding' }).waitFor();
      await page.getByLabel('Unit').selectOption('fraction');
      await page.getByRole('group', { name: 'Quick shares' }).getByRole('button', { name: '¾' }).click();
      await page.getByText(/^¾ of the dish/).waitFor();
      await page.getByRole('button', { name: 'Add to diary' }).click();
      await page.waitForURL(new RegExp(`/nutrition\\?date=${DAY}$`));
      await page.getByRole('region', { name: 'Dinner' }).getByText('Bread pudding').waitFor();

      // The rest shows as a leftover; one action adds it to lunch on the next day.
      await page.goto(`${app.origin()}/nutrition/add?date=${NEXT_DAY}&meal=lunch`);
      const leftovers = page.getByRole('region', { name: 'Leftovers' });
      await leftovers.getByText(/¼ left · 1 serving/).waitFor();
      await leftovers.getByRole('button', { name: 'Add the rest of Bread pudding' }).click();
      await page.waitForURL(new RegExp(`/nutrition\\?date=${NEXT_DAY}$`));
      await page.getByRole('region', { name: 'Lunch' }).getByText('Bread pudding').waitFor();

      const days = await Promise.all(
        [DAY, NEXT_DAY].map(
          async (date) =>
            (await app.call(user, 'GET', `/diary/days/${date}`)) as {
              entries: { dishFraction: number; nutrients: { energyKcal: number } }[];
            },
        ),
      );
      expect(days.map((d) => d.entries.map((e) => e.dishFraction))).toEqual([[0.75], [0.25]]);
      expect(days[0]!.entries[0]!.nutrients.energyKcal).toBeCloseTo(3 * days[1]!.entries[0]!.nutrients.energyKcal, 0);
      const left = (await app.call(user, 'GET', '/diary/leftovers')) as { items: unknown[] };
      expect(left.items).toEqual([]);

      // Reopen the fully consumed batch from the diary and correct only this portion's snapshot.
      await page.getByRole('region', { name: 'Lunch' }).getByText('Bread pudding').click();
      await amount.fill('200');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.waitForURL(new RegExp(`/nutrition\\?date=${NEXT_DAY}$`));
      const corrected = (await app.call(user, 'GET', `/diary/days/${NEXT_DAY}`)) as (typeof days)[number];
      expect(corrected.entries).toHaveLength(1);
      expect(corrected.entries[0]!.dishFraction).toBe(0.25);
      expect(corrected.entries[0]!.nutrients.energyKcal).toBeCloseTo(days[1]!.entries[0]!.nutrients.energyKcal / 2, 0);
      const previous = (await app.call(user, 'GET', `/diary/days/${DAY}`)) as (typeof days)[number];
      expect(previous.entries).toEqual(days[0]!.entries);
      expect(errors).toEqual([]);
      await close();
    });

    it('adds an ingredient by its barcode, as the diary search does (#649)', async () => {
      const user = await app.newUser();
      await consent(user);
      const { page, errors, close } = await app.open(user);
      await page.goto(`${app.origin()}/nutrition/recipes/new`);
      await page.getByRole('heading', { level: 1, name: 'New recipe' }).waitFor();
      await page.getByLabel('Name', { exact: true }).fill('Porridge');
      const search = page.getByRole('search', { name: 'Search ingredients' });

      // A barcode adds the product with 100 g, without a list of results.
      await search.getByLabel('Add ingredient').fill('3229820019307');
      await search.getByRole('button', { name: 'Search' }).click();
      const amount = page.getByLabel("Amount of Flocons d'avoine");
      await amount.waitFor();
      expect(await amount.inputValue()).toBe('100');
      await amount.fill('60');
      await page.getByRole('button', { name: 'Save recipe' }).click();
      await page.getByRole('heading', { level: 1, name: 'Porridge' }).waitFor();
      const recipes = (await app.call(user, 'GET', '/recipes')) as {
        items: { ingredients: { foodSource: string; foodRef: string; amount: number }[] }[];
      };
      expect(recipes.items[0]!.ingredients).toEqual([
        expect.objectContaining({ foodSource: 'off', foodRef: '3229820019307', amount: 60 }),
      ]);
      expect(errors).toEqual([]);
      await close();
    });

    it('adjusts a dish while logging and saves the change back to its recipe', async () => {
      const user = await app.newUser();
      await consent(user);
      const recipe = (await app.call(
        user,
        'POST',
        '/recipes',
        {
          name: 'Chili',
          ingredients: [ingredient('Beans', 400, 360), ingredient('Rice', 200, 700)],
          servings: 2,
          totalGrams: null,
        },
        201,
      )) as { id: string };
      const dish = (await app.call(
        user,
        'POST',
        `/recipes/${recipe.id}/dishes`,
        { cookedOn: DAY },
        201,
      )) as unknown as Dish;

      const { page, errors, close } = await app.open(user);
      await page.goto(`${app.origin()}/nutrition/dishes/${dish.id}?date=${DAY}&meal=lunch`);
      await page.getByRole('heading', { level: 1, name: 'Chili' }).waitFor();
      // Less rice this time, and log one of the two servings.
      await page.getByLabel('Amount of Rice').fill('100');
      await page.getByRole('region', { name: 'Ingredients' }).getByRole('button', { name: 'Remove Beans' }).waitFor();
      await page.getByLabel('Quantity').fill('1');
      await page.getByRole('button', { name: 'Add to diary' }).click();
      await page.waitForURL(new RegExp(`/nutrition\\?date=${DAY}$`));

      const adjusted = (await app.call(user, 'GET', `/dishes/${dish.id}`)) as unknown as Dish;
      expect(adjusted.ingredients.map((i) => i.amount)).toEqual([400, 100]);
      expect(adjusted.remainingFraction).toBe(0.5);
      const day = (await app.call(user, 'GET', `/diary/days/${DAY}`)) as {
        entries: { nutrients: { energyKcal: number } }[];
      };
      // (360 + 350) kcal / 2 servings.
      expect(day.entries[0]!.nutrients.energyKcal).toBe(355);

      await page.goto(`${app.origin()}/nutrition/dishes/${dish.id}?date=${DAY}&meal=dinner`);
      await page.getByRole('button', { name: 'Update the recipe' }).click();
      await expect
        .poll(async () =>
          ((await app.call(user, 'GET', `/recipes/${recipe.id}`)) as unknown as Dish).ingredients.map((i) => i.amount),
        )
        .toEqual([400, 100]);
      expect(errors).toEqual([]);
      await close();
    });

    it('keeps the form and shows the error when the portion fails after the adjustment saved', async () => {
      const user = await app.newUser();
      await consent(user);
      const recipe = (await app.call(
        user,
        'POST',
        '/recipes',
        {
          name: 'Stew',
          ingredients: [ingredient('Lentils', 400, 400), ingredient('Carrots', 200, 80)],
          servings: 2,
          totalGrams: null,
        },
        201,
      )) as { id: string };
      const dish = (await app.call(
        user,
        'POST',
        `/recipes/${recipe.id}/dishes`,
        { cookedOn: DAY },
        201,
      )) as unknown as Dish;

      const { page, errors, close } = await app.open(user);
      await page.goto(`${app.origin()}/nutrition/dishes/${dish.id}?date=${DAY}&meal=lunch`);
      await page.getByRole('heading', { level: 1, name: 'Stew' }).waitFor();
      // Another device eats ¾ while this page still shows the whole dish.
      await app.call(user, 'POST', `/dishes/${dish.id}/portions`, { date: DAY, meal: 'lunch', fraction: 0.75 }, 201);
      await page.getByLabel('Amount of Carrots').fill('100');
      await page.getByLabel('Quantity').fill('1');
      await page.getByRole('button', { name: 'Add to diary' }).click();

      await page
        .getByRole('alert')
        .getByText(/less left of the dish than this portion/)
        .waitFor();
      // The adjustment was saved, the portion was not, and the form kept what was entered.
      await expect
        .poll(async () =>
          ((await app.call(user, 'GET', `/dishes/${dish.id}`)) as unknown as Dish).ingredients.map((i) => i.amount),
        )
        .toEqual([400, 100]);
      await expect(page.getByLabel('Quantity').inputValue()).resolves.toBe('1');
      await expect(page.getByLabel('Amount of Carrots').inputValue()).resolves.toBe('100');
      await expect(page.getByRole('button', { name: 'Add to diary' }).isEnabled()).resolves.toBe(true);
      expect(page.url()).toContain(`/nutrition/dishes/${dish.id}`);
      const day = (await app.call(user, 'GET', `/diary/days/${DAY}`)) as { entries: unknown[] };
      expect(day.entries).toHaveLength(1);
      expect(errors).toEqual([]);
      await close();
    });
  },
);
