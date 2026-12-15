// AI meal recognition (task 3.8c) end to end: the production build, the built API and the built worker against a
// stand-in for the model provider that answers with the recorded 3.8a fixtures. A description is recognised, the
// questions are answered, the refined items are reviewed (a catalog match, the AI estimate, a changed amount, a dropped
// item) and only the confirmation writes the diary. A photo goes through the signed upload; a broken answer fails, and
// a missing consent is named.
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { consentVersions } from '@enduva/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startWorker } from './local-stack';
import { stack, strengthApp, type User } from './strength-app';

const fixture = (name: string): string =>
  (
    JSON.parse(readFileSync(new URL(`../../api/test/fixtures/ai/${name}.json`, import.meta.url), 'utf8')) as {
      responses: { text: string }[];
    }
  ).responses[0]!.text;
const RECOGNITION = fixture('nutrition-recognition-en');
const REFINEMENT = fixture('nutrition-refinement-en');
/** A dish with loose items (#612): Chili con Carne, a roll and a cola. */
const DISH = fixture('nutrition-recognition-dish-items-de');
/** A description that makes the stand-in answer with something that isn't the schema. */
const BROKEN = 'broken answer please';

/** A JPEG container Storage and the API accept; the stand-in model doesn't look at it. */
const PHOTO = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00,
  0x00, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x6d, 0x65, 0x61, 0x6c, 0xff, 0xd9,
]);

// The OpenAI Responses API as the worker's provider SDK reads it: the refinement for a prompt with a first estimate, the first
// estimate otherwise.
const provider = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk: Buffer) => (body += chunk.toString()));
  req.on('end', () => {
    const text = body.includes(BROKEN)
      ? '{"items":"none"}'
      : body.includes('Chili')
        ? DISH
        : body.includes('First estimate:')
          ? REFINEMENT
          : RECOGNITION;
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        id: 'resp_e2e',
        created_at: 0,
        model: 'e2e-model',
        output: [
          {
            type: 'message',
            role: 'assistant',
            id: 'msg_e2e',
            content: [{ type: 'output_text', text, annotations: [] }],
          },
        ],
        usage: { input_tokens: 700, output_tokens: 350 },
      }),
    );
  });
});
provider.listen(0, '127.0.0.1');
await once(provider, 'listening');

const AI_ENV = {
  OPENAI_API_KEY: 'e2e',
  OPENAI_BASE_URL: `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`,
  AI_MODEL_FAST: 'e2e-model',
  AI_MODEL_SMART: 'e2e-model',
  AI_MODEL_VISION: 'e2e-model',
};
const app = strengthApp(AI_ENV);

let stopWorker: (() => Promise<void>) | undefined;
beforeAll(async () => {
  if (stack === undefined) return;
  stopWorker = (await startWorker(stack, AI_ENV)).stop;
});
afterAll(async () => {
  await stopWorker?.();
  provider.close();
});

const DATE = '2026-12-08';

async function consent(user: User, ...purposes: ('health_data' | 'ai_nutrition')[]) {
  for (const purpose of purposes)
    await app.call(user, 'PUT', `/me/consents/${purpose}`, {
      granted: true,
      consentVersion: consentVersions[purpose],
      source: 'web',
    });
}

const diaryEntries = async (user: User) =>
  ((await app.call(user, 'GET', `/diary/days/${DATE}`)) as { entries: Record<string, unknown>[] }).entries;

describe.skipIf(stack === undefined)(
  `AI meal recognition (local Supabase${stack ? '' : ': SKIPPED, not running'})`,
  () => {
    it('recognises a description, refines it with the answers and logs the reviewed items only on confirm', async () => {
      const user = await newUser();
      // The user's own food is a catalog match for the pasta bake.
      await app.call(
        user,
        'POST',
        '/custom-foods',
        {
          name: 'Pasta bake',
          basis: 'g',
          nutrients: { energyKcal: 150, protein: 7, fat: 5, carbohydrate: 18 },
          origin: 'manual',
        },
        201,
      );
      const { page, errors, close } = await app.open(user);
      await page.goto(`${app.origin()}/nutrition/add?date=${DATE}&meal=dinner`);
      await page.getByRole('link', { name: /Recognise with AI/ }).click();
      await page.getByRole('heading', { level: 1, name: 'Recognise a meal' }).waitFor();

      await page.getByLabel('What did you eat?').fill('Pasta bake with salad');
      await page.getByRole('button', { name: 'Recognise' }).click();
      await page.getByRole('heading', { name: 'A few questions' }).waitFor({ timeout: 30_000 });
      await page.getByRole('radio', { name: 'Lots of cheese' }).check();
      await page.getByRole('radio', { name: 'Large plate' }).check();
      await page.getByRole('button', { name: 'Update estimate' }).click();
      await page.getByRole('heading', { name: 'Check the items' }).waitFor({ timeout: 30_000 });

      // The refined items: the cheese came in with the answers.
      const item = (name: string) => page.getByRole('group', { name, exact: true });
      expect(await item('Cheese topping (gouda)').count()).toBe(1);
      const bake = item('Pasta bake');
      const bakeFood = bake.getByLabel('Food');
      const custom = bakeFood.locator('option', { hasText: 'Pasta bake · 150 kcal per 100 g' });
      await bakeFood.selectOption({ value: (await custom.getAttribute('value'))! });
      await bake.getByLabel('Amount (g)').fill('400');
      await item('Cheese topping (gouda)').getByLabel('Food').selectOption('estimate');
      const salad = item('Mixed salad');
      await salad.getByLabel('Food').selectOption('estimate');
      await salad.getByLabel('Amount (g)').fill('150');
      await item('Salad dressing (vinaigrette)').getByLabel('Add this item').uncheck();
      // Nothing is saved before the confirmation.
      expect(await diaryEntries(user)).toEqual([]);

      const recognitionUrl = page.url();
      await page.getByRole('button', { name: 'Add to diary' }).click();
      await page.waitForURL(/\/nutrition\?date=2026-12-08$/);
      const entries = await diaryEntries(user);
      expect(entries).toHaveLength(3);
      expect(entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            meal: 'dinner',
            foodSource: 'custom',
            name: 'Pasta bake',
            amount: 400,
            source: 'ai_text',
            nutrients: expect.objectContaining({ energyKcal: 600, protein: 28 }),
          }),
          // The estimate of 60 g, kept as it is.
          expect.objectContaining({
            foodSource: null,
            name: 'Cheese topping (gouda)',
            amount: 60,
            nutrients: expect.objectContaining({ energyKcal: 215 }),
          }),
          // 17 kcal per 100 g estimated, 150 g logged.
          expect.objectContaining({
            foodSource: null,
            name: 'Mixed salad',
            amount: 150,
            nutrients: expect.objectContaining({ energyKcal: 25.5 }),
          }),
        ]),
      );

      // Confirming the same recognition again (a reload after a lost answer) logs nothing twice; the meal stays locked.
      await page.goto(recognitionUrl);
      await page.getByRole('heading', { name: 'Check the items' }).waitFor();
      expect(await page.getByLabel('Meal').isDisabled()).toBe(true);
      expect(await page.getByLabel('Meal').inputValue()).toBe('dinner');
      await item('Salad dressing (vinaigrette)').getByLabel('Add this item').uncheck();
      await page.getByRole('button', { name: 'Add to diary' }).click();
      await page.waitForURL(/\/nutrition\?date=2026-12-08$/);
      expect(await diaryEntries(user)).toEqual(entries);

      // Another browser (no stored destination) for another meal: the entries written before stay where they are.
      const other = await app.open(user);
      await other.page.goto(recognitionUrl);
      await other.page.getByRole('heading', { name: 'Check the items' }).waitFor();
      await other.page.getByLabel('Meal').selectOption('breakfast');
      await other.page
        .getByRole('group', { name: 'Salad dressing (vinaigrette)', exact: true })
        .getByLabel('Add this item')
        .uncheck();
      await other.page.getByRole('button', { name: 'Add to diary' }).click();
      await other.page.waitForURL(/\/nutrition\?date=2026-12-08$/);
      expect(await diaryEntries(user)).toEqual(entries);
      expect(other.errors).toEqual([]);
      await other.close();
      expect(errors).toEqual([]);
      await close();
    });

    it('logs a recognised dish as a dish with the share eaten, and its other items on their own (#612)', async () => {
      const user = await newUser();
      const { page, errors, close } = await app.open(user);
      await page.goto(`${app.origin()}/nutrition/recognize?date=${DATE}&meal=lunch`);
      await page.getByLabel('What did you eat?').fill('Chili con Carne with a roll and a cola');
      await page.getByRole('button', { name: 'Recognise' }).click();
      await page.getByRole('heading', { name: 'Check the items' }).waitFor({ timeout: 30_000 });

      const dish = page.getByRole('group', { name: 'Chili con Carne', exact: true });
      expect(await dish.getByRole('group').count()).toBe(4);
      await dish.getByLabel('Eaten (%)').fill('50');
      await dish.getByLabel('Also save as a recipe').check();
      await page.getByRole('group', { name: 'Cola', exact: true }).getByLabel('Add this item').uncheck();
      const recognitionUrl = page.url();
      await page.getByRole('button', { name: 'Add to diary' }).click();
      await page.waitForURL(/\/nutrition\?date=2026-12-08$/);

      const entries = await diaryEntries(user);
      expect(entries).toHaveLength(2);
      const chili = entries.find((entry) => entry.name === 'Chili con Carne')!;
      expect(chili).toMatchObject({ meal: 'lunch', source: 'ai_text', dishFraction: 0.5 });
      expect(entries.find((entry) => entry.name !== 'Chili con Carne')).toMatchObject({ amount: 60 });
      const dishes = (await app.call(user, 'GET', '/dishes')) as { items: Record<string, unknown>[] };
      expect(dishes.items).toEqual([
        expect.objectContaining({ id: chili['dishId'], name: 'Chili con Carne', remainingFraction: 0.5 }),
      ]);
      expect(((dishes.items[0]!['ingredients'] as unknown[]) ?? []).length).toBe(4);
      const recipes = (await app.call(user, 'GET', '/recipes')) as { items: Record<string, unknown>[] };
      expect(recipes.items).toEqual([
        expect.objectContaining({ id: dishes.items[0]!['recipeId'], name: 'Chili con Carne' }),
      ]);

      // A reload after the save (as after a lost answer): the dish is locked as written, and confirming again changes
      // nothing, neither the dish, its entry nor its recipe.
      await page.goto(recognitionUrl);
      await page.getByRole('heading', { name: 'Check the items' }).waitFor();
      await page.waitForFunction(() =>
        [...document.querySelectorAll('fieldset')].some(
          (set) => set.querySelector('legend')?.textContent === 'Chili con Carne' && set.disabled,
        ),
      );
      expect(await dish.getByLabel('Also save as a recipe').isDisabled()).toBe(true);
      await page.getByRole('group', { name: 'Cola', exact: true }).getByLabel('Add this item').uncheck();
      await page.getByRole('button', { name: 'Add to diary' }).click();
      await page.waitForURL(/\/nutrition\?date=2026-12-08$/);
      expect(await diaryEntries(user)).toEqual(entries);
      expect(((await app.call(user, 'GET', '/dishes')) as { items: unknown[] }).items).toEqual(dishes.items);
      expect(((await app.call(user, 'GET', '/recipes')) as { items: unknown[] }).items).toEqual(recipes.items);
      expect(errors).toEqual([]);
      await close();
    });

    it('never adds a recipe to a dish saved before, even from a stale review (#612)', async () => {
      const user = await newUser();
      const { page, errors, close } = await app.open(user);
      await page.goto(`${app.origin()}/nutrition/recognize?date=${DATE}&meal=lunch`);
      await page.getByLabel('What did you eat?').fill('Chili con Carne with a roll and a cola');
      await page.getByRole('button', { name: 'Recognise' }).click();
      await page.getByRole('heading', { name: 'Check the items' }).waitFor({ timeout: 30_000 });

      // A second tab opens the review before the first one saves, so it doesn't know the dish is written.
      const stale = await app.open(user);
      await stale.page.goto(page.url());
      await stale.page.getByRole('heading', { name: 'Check the items' }).waitFor();
      const staleDish = stale.page.getByRole('group', { name: 'Chili con Carne', exact: true });
      await staleDish.getByLabel('Eaten (%)').waitFor();

      await page.getByRole('button', { name: 'Add to diary' }).click();
      await page.waitForURL(/\/nutrition\?date=2026-12-08$/);
      const entries = await diaryEntries(user);
      const dishes = (await app.call(user, 'GET', '/dishes')) as { items: Record<string, unknown>[] };
      expect(dishes.items).toEqual([expect.objectContaining({ name: 'Chili con Carne', recipeId: null })]);

      // The stale tab asks for a recipe and another share: the server finds the dish written and leaves it alone.
      await staleDish.getByLabel('Eaten (%)').fill('50');
      await staleDish.getByLabel('Also save as a recipe').check();
      await stale.page.getByRole('button', { name: 'Add to diary' }).click();
      await stale.page.waitForURL(/\/nutrition\?date=2026-12-08$/);
      expect(await diaryEntries(user)).toEqual(entries);
      expect(((await app.call(user, 'GET', '/dishes')) as { items: unknown[] }).items).toEqual(dishes.items);
      expect(((await app.call(user, 'GET', '/recipes')) as { items: unknown[] }).items).toEqual([]);
      expect(stale.errors).toEqual([]);
      await stale.close();
      expect(errors).toEqual([]);
      await close();
    });

    it('leaves no recipe without its dish when two saves overlap (#612)', async () => {
      const user = await newUser();
      const first = await app.open(user);
      await first.page.goto(`${app.origin()}/nutrition/recognize?date=${DATE}&meal=lunch`);
      await first.page.getByLabel('What did you eat?').fill('Chili con Carne with a roll and a cola');
      await first.page.getByRole('button', { name: 'Recognise' }).click();
      await first.page.getByRole('heading', { name: 'Check the items' }).waitFor({ timeout: 30_000 });
      const second = await app.open(user);
      await second.page.goto(first.page.url());
      await second.page.getByRole('heading', { name: 'Check the items' }).waitFor();
      const dish = (page: typeof first.page) => page.getByRole('group', { name: 'Chili con Carne', exact: true });
      await dish(second.page).getByLabel('Also save as a recipe').check();

      // Both confirm at once, one with a recipe and one without: whichever dish is written, a recipe exists only if
      // that dish links it.
      await Promise.all(
        [first, second].map(async ({ page }) => {
          await page.getByRole('button', { name: 'Add to diary' }).click();
          await page.waitForURL(/\/nutrition\?date=2026-12-08$/);
        }),
      );
      const dishes = (await app.call(user, 'GET', '/dishes')) as { items: Record<string, unknown>[] };
      expect(dishes.items).toHaveLength(1);
      const recipes = (await app.call(user, 'GET', '/recipes')) as { items: Record<string, unknown>[] };
      const linked = dishes.items[0]!['recipeId'];
      expect(recipes.items.map((recipe) => recipe['id'])).toEqual(linked === null ? [] : [linked]);
      expect((await diaryEntries(user)).filter((entry) => entry.name === 'Chili con Carne')).toHaveLength(1);
      expect([...first.errors, ...second.errors]).toEqual([]);
      await second.close();
      await first.close();
    });

    it('adds the reviewed items as ingredients of a new dish, without writing the diary (#649)', async () => {
      const user = await newUser();
      const { page, errors, close } = await app.open(user);
      await page.goto(`${app.origin()}/nutrition/dishes/new?date=${DATE}&meal=dinner`);
      await page.getByRole('heading', { level: 1, name: 'Dish without a recipe' }).waitFor();
      await page.getByLabel('Name', { exact: true }).fill('Pasta night');
      await page.getByRole('button', { name: 'Recognise with AI' }).click();
      const dialog = page.getByRole('dialog', { name: 'Recognise a meal' });
      await dialog.getByLabel('What did you eat?').fill('Pasta bake with salad');
      await dialog.getByRole('button', { name: 'Recognise' }).click();
      await dialog.getByRole('button', { name: 'Skip' }).click({ timeout: 30_000 });
      await dialog.getByRole('heading', { name: 'Check the items' }).waitFor();
      await dialog.getByRole('group', { name: 'Salad dressing (vinaigrette)' }).getByLabel('Add this item').uncheck();
      await dialog.getByRole('group', { name: 'Pasta bake', exact: true }).getByLabel('Food').selectOption('estimate');
      await dialog.getByRole('group', { name: 'Pasta bake', exact: true }).getByLabel('Amount (g)').fill('350');
      await dialog.getByRole('button', { name: 'Add as ingredients' }).click();
      await dialog.waitFor({ state: 'detached' });

      // The kept items are ingredients now; nothing went to the diary, and the dish isn't saved yet.
      expect(await page.getByLabel('Amount of Pasta bake').inputValue()).toBe('350');
      await page.getByLabel('Amount of Mixed salad').waitFor();
      expect(await page.getByLabel(/^Amount of Salad dressing/).count()).toBe(0);
      expect(await diaryEntries(user)).toEqual([]);
      expect(((await app.call(user, 'GET', '/dishes')) as { items: unknown[] }).items).toEqual([]);

      await page.getByRole('button', { name: 'Create and log' }).click();
      await page.getByRole('heading', { level: 1, name: 'Pasta night' }).waitFor();
      const dishes = (await app.call(user, 'GET', '/dishes')) as {
        items: { ingredients: { name: string; amount: number; foodSource: string | null }[] }[];
      };
      expect(dishes.items[0]!.ingredients).toEqual([
        expect.objectContaining({ name: 'Pasta bake', amount: 350, foodSource: null }),
        expect.objectContaining({ name: 'Mixed salad' }),
      ]);
      expect(errors).toEqual([]);
      await close();
    });

    it.each(['close button', 'Escape key'] as const)(
      'adds nothing when the dialog closes (%s) while the chosen foods are still loading (#649)',
      async (closing) => {
        const user = await newUser();
        await app.call(
          user,
          'POST',
          '/custom-foods',
          {
            name: 'Pasta bake',
            basis: 'g',
            nutrients: { energyKcal: 150, protein: 7, fat: 5, carbohydrate: 18 },
            origin: 'manual',
          },
          201,
        );
        const { page, errors, close } = await app.open(user);
        await page.goto(`${app.origin()}/nutrition/dishes/new?date=${DATE}&meal=dinner`);
        await page.getByRole('heading', { level: 1, name: 'Dish without a recipe' }).waitFor();
        await page.getByRole('button', { name: 'Recognise with AI' }).click();
        const dialog = page.getByRole('dialog', { name: 'Recognise a meal' });
        await dialog.getByLabel('What did you eat?').fill('Pasta bake with salad');
        await dialog.getByRole('button', { name: 'Recognise' }).click();
        await dialog.getByRole('button', { name: 'Skip' }).click({ timeout: 30_000 });
        await dialog.getByRole('heading', { name: 'Check the items' }).waitFor();
        for (const name of ['Mixed salad', 'Salad dressing (vinaigrette)'])
          await dialog.getByRole('group', { name, exact: true }).getByLabel('Add this item').uncheck();
        const bakeFood = dialog.getByRole('group', { name: 'Pasta bake', exact: true }).getByLabel('Food');
        const custom = bakeFood.locator('option', { hasText: 'Pasta bake · 150 kcal per 100 g' });
        await bakeFood.selectOption({ value: (await custom.getAttribute('value'))! });

        // The custom food's lookup is held back; the dialog closes before it answers.
        let held = 0;
        await page.route('**/_serverFn/**', async (route) => {
          held++;
          await new Promise((resolve) => setTimeout(resolve, 3_000));
          await route.continue().catch(() => undefined);
        });
        await dialog.getByRole('button', { name: 'Add as ingredients' }).click();
        await expect.poll(() => held).toBeGreaterThan(0);
        if (closing === 'close button') await dialog.getByRole('button', { name: 'Close' }).click();
        else await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached' });
        await page.waitForTimeout(4_000);
        await page.unroute('**/_serverFn/**');
        expect(await page.getByLabel('Amount of Pasta bake').count()).toBe(0);
        await page.getByText('No ingredients yet.', { exact: false }).waitFor();
        expect(errors).toEqual([]);
        await close();
      },
    );

    it('says how many items fit when the recipe is nearly full (#649)', async () => {
      const user = await newUser();
      const ingredients = Array.from({ length: 49 }, (_, i) => ({
        foodSource: null,
        foodRef: null,
        name: `Spice ${i + 1}`,
        amount: 1,
        amountUnit: 'g',
        nutrients: { energyKcal: 3 },
      }));
      const recipe = (await app.call(
        user,
        'POST',
        '/recipes',
        { name: 'Curry', ingredients, servings: null, totalGrams: null },
        201,
      )) as { id: string };
      const { page, errors, close } = await app.open(user);
      await page.goto(`${app.origin()}/nutrition/recipes/${recipe.id}`);
      await page.getByLabel('Amount of Spice 49').waitFor();
      await page.getByRole('button', { name: 'Recognise with AI' }).click();
      const dialog = page.getByRole('dialog', { name: 'Recognise a meal' });
      await dialog.getByLabel('What did you eat?').fill('Pasta bake with salad');
      await dialog.getByRole('button', { name: 'Recognise' }).click();
      await dialog.getByRole('button', { name: 'Skip' }).click({ timeout: 30_000 });
      await dialog.getByRole('heading', { name: 'Check the items' }).waitFor();
      await dialog.getByRole('button', { name: 'Add as ingredients' }).click();
      await dialog.getByRole('alert').getByText('Only 1 more ingredients fit. Leave out some items.').waitFor();
      for (const name of ['Mixed salad', 'Salad dressing (vinaigrette)'])
        await dialog.getByRole('group', { name, exact: true }).getByLabel('Add this item').uncheck();
      await dialog.getByRole('group', { name: 'Pasta bake', exact: true }).getByLabel('Food').selectOption('estimate');
      await dialog.getByRole('button', { name: 'Add as ingredients' }).click();
      await dialog.waitFor({ state: 'detached' });
      await page.getByLabel('Amount of Pasta bake').waitFor();
      expect(await page.getByLabel(/^Amount of /).count()).toBe(50);
      expect(errors).toEqual([]);
      await close();
    });

    it('uploads a photo, skips the questions and logs the estimate in German', async () => {
      const user = await newUser();
      const { page, errors, close } = await app.open(user, 'de-DE');
      await page.goto(`${app.origin()}/nutrition/recognize?date=${DATE}&meal=lunch`);
      await page
        .getByLabel('Foto (optional)')
        .setInputFiles({ name: 'meal.jpg', mimeType: 'image/jpeg', buffer: PHOTO });
      await page.getByRole('button', { name: 'Erkennen' }).click();
      await page.getByRole('heading', { name: 'Ein paar Fragen' }).waitFor({ timeout: 30_000 });
      await page.getByRole('button', { name: 'Überspringen' }).click();
      await page.getByRole('heading', { name: 'Bestandteile prüfen' }).waitFor();
      for (const name of ['Pasta bake', 'Mixed salad'])
        await page.getByRole('group', { name, exact: true }).getByLabel('Diesen Bestandteil eintragen').uncheck();
      await page
        .getByRole('group', { name: 'Salad dressing (vinaigrette)' })
        .getByLabel('Lebensmittel')
        .selectOption('estimate');
      await page.getByRole('button', { name: 'Ins Tagebuch eintragen' }).click();
      await page.waitForURL(/\/nutrition\?date=2026-12-08$/);
      expect(await diaryEntries(user)).toEqual([
        expect.objectContaining({
          meal: 'lunch',
          name: 'Salad dressing (vinaigrette)',
          amount: 20,
          source: 'ai_photo',
          nutrients: expect.objectContaining({ energyKcal: 70 }),
        }),
      ]);
      expect(errors).toEqual([]);
      await close();
    });

    it('saves after a refused write once its cause is fixed', async () => {
      const user = await newUser();
      const { page, errors, close } = await app.open(user);
      await page.goto(`${app.origin()}/nutrition/recognize?date=${DATE}&meal=snack`);
      await page.getByLabel('What did you eat?').fill('Pasta bake with salad');
      await page.getByRole('button', { name: 'Recognise' }).click();
      await page.getByRole('button', { name: 'Skip' }).click({ timeout: 30_000 });
      await page.getByRole('heading', { name: 'Check the items' }).waitFor();
      for (const name of ['Mixed salad', 'Salad dressing (vinaigrette)'])
        await page.getByRole('group', { name, exact: true }).getByLabel('Add this item').uncheck();
      await page.getByRole('group', { name: 'Pasta bake', exact: true }).getByLabel('Food').selectOption('estimate');

      // The health data consent is withdrawn meanwhile: the write is refused and nothing is saved.
      await app.call(user, 'PUT', '/me/consents/health_data', { granted: false, source: 'web' });
      await page.getByRole('button', { name: 'Add to diary' }).click();
      await page.getByRole('alert').waitFor();
      await consent(user, 'health_data');
      expect(await diaryEntries(user)).toEqual([]);

      // Granted again, the same confirmation saves the entry.
      await page.getByRole('button', { name: 'Add to diary' }).click();
      await page.waitForURL(/\/nutrition\?date=2026-12-08$/);
      expect(await diaryEntries(user)).toEqual([
        expect.objectContaining({ meal: 'snack', name: 'Pasta bake', foodSource: null, source: 'ai_text' }),
      ]);
      expect(errors).toEqual([]);
      await close();
    });

    it('says when the recognition failed and when the AI consent is missing', async () => {
      const user = await newUser();
      const { page, errors, close } = await app.open(user);
      await page.goto(`${app.origin()}/nutrition/recognize?date=${DATE}`);
      await page.getByLabel('What did you eat?').fill(BROKEN);
      await page.getByRole('button', { name: 'Recognise' }).click();
      await page.getByText("The meal couldn't be recognised.", { exact: false }).waitFor({ timeout: 30_000 });
      await page.getByRole('button', { name: 'Start again' }).click();
      await page.getByLabel('What did you eat?').waitFor();
      await close();

      const withoutAi = await newUser('health_data');
      const german = await app.open(withoutAi, 'de-DE');
      await german.page.goto(`${app.origin()}/nutrition/recognize?date=${DATE}`);
      await german.page.getByLabel('Was hast du gegessen?').fill('Nudelauflauf');
      await german.page.getByRole('button', { name: 'Erkennen' }).click();
      await german.page.getByText('Einwilligung zur „KI-Erkennung von Mahlzeiten“', { exact: false }).waitFor();
      expect(await diaryEntries(withoutAi)).toEqual([]);
      expect([...errors, ...german.errors]).toEqual([]);
      await german.close();
    });
  },
);

async function newUser(...purposes: ('health_data' | 'ai_nutrition')[]) {
  const user = await app.newUser();
  await consent(user, ...(purposes.length > 0 ? purposes : (['health_data', 'ai_nutrition'] as const)));
  return user;
}
