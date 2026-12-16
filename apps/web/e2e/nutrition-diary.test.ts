// The diary (task 3.6) end to end, against the API and the BLS fixtures of db/seeds: log a food from the search
// by serving, quick-add calories and macros, delete an entry, log a weight and see it in the chart, and the hint that
// links to the consent when the health-data consent is missing. Also custom foods, editing an amount, and old
// food-search links.
import { consentVersions } from '@enduva/contracts';
import { describe, expect, it } from 'vitest';
import { stack, strengthApp, type User } from './strength-app';

const app = strengthApp();
const DAY = '2026-12-01';

async function consent(user: User) {
  await app.call(user, 'PUT', '/me/consents/health_data', {
    granted: true,
    consentVersion: consentVersions.health_data,
    source: 'web',
  });
}

describe.skipIf(stack === undefined)(`diary (local Supabase${stack ? '' : ': SKIPPED, not running'})`, () => {
  it('logs a food from the search by serving, with its nutrient snapshot', async () => {
    const user = await app.newUser();
    await consent(user);
    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/nutrition?date=${DAY}`);
    await page.getByRole('heading', { level: 1, name: 'Diary' }).waitFor();
    await page.getByRole('link', { name: 'Add to Breakfast' }).click();
    await page.getByRole('heading', { level: 1, name: 'Add food' }).waitFor();

    const search = page.getByRole('search', { name: 'Search foods' });
    await search.getByLabel('Food').fill('whole grain bread');
    await search.getByRole('button', { name: 'Search' }).click();
    const first = page.getByRole('region', { name: 'Foods' }).getByRole('link').first();
    await expect.poll(() => first.textContent()).toMatch(/Wholemeal bread\s*BLS · 1 slice · 45 g/);
    await first.click();
    await page.getByRole('heading', { level: 1, name: 'Wholemeal bread' }).waitFor();

    // A slice is 45 g (seed); two of them.
    await page.getByLabel('Unit').selectOption('slice');
    await page.getByLabel('Quantity').fill('2');
    await page.getByText('90 g').waitFor();
    await page.getByRole('button', { name: 'Add to diary' }).click();
    await page.waitForURL(new RegExp(`/nutrition\\?date=${DAY}$`));

    const breakfast = page.getByRole('region', { name: 'Breakfast' });
    await breakfast.getByText('Wholemeal bread').waitFor();
    await breakfast.getByText('2 × 1 slice (90 g)').waitFor();

    const day = (await app.call(user, 'GET', `/diary/days/${DAY}`)) as {
      entries: {
        meal: string;
        foodSource: string;
        amount: number;
        servingCount: number;
        nutrients: { energyKcal: number };
      }[];
      totals: { energyKcal: number };
    };
    expect(day.entries).toHaveLength(1);
    expect(day.entries[0]).toMatchObject({ meal: 'breakfast', foodSource: 'bls', amount: 90, servingCount: 2 });
    expect(day.entries[0]!.nutrients.energyKcal).toBeGreaterThan(0);
    const totals = page.getByRole('region', { name: 'Day totals' });
    await totals.getByText(`${day.totals.energyKcal} kcal`).waitFor();

    // The row has the food's illustration (BLS foods have no photo); the entry shows the food above its form.
    expect(await breakfast.locator('li[data-entry] > span[aria-hidden="true"]').textContent()).toBe('🍞');
    await breakfast.getByRole('link', { name: /Wholemeal bread/ }).click();
    const food = page.getByRole('region', { name: 'Logged food' });
    await food.getByText(/^BLS · .*kcal/).waitFor();
    await food.getByRole('link', { name: 'Food details' }).click();
    await page.getByRole('heading', { level: 1, name: 'Wholemeal bread' }).waitFor();
    await page.waitForURL(/\/nutrition\/foods\/bls\//);
    expect(errors).toEqual([]);
    await close();
  });

  it('quick-adds calories and macros and deletes the entry', async () => {
    const user = await app.newUser();
    await consent(user);
    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/nutrition/add?date=${DAY}&meal=lunch`);
    const quick = page.getByRole('region', { name: 'Quick add' });
    await quick.getByLabel('Label (optional)').fill('Canteen lunch');
    await quick.getByLabel('Calories (kcal)').fill('640');
    await quick.getByLabel('Protein (g)').fill('35');
    await quick.getByRole('button', { name: 'Add to diary' }).click();
    await page.waitForURL(new RegExp(`/nutrition\\?date=${DAY}$`));

    const lunch = page.getByRole('region', { name: 'Lunch' });
    await lunch.getByText('Canteen lunch').waitFor();
    await page.getByRole('region', { name: 'Day totals' }).getByText('640 kcal').waitFor();

    await lunch.getByRole('button', { name: 'Delete Canteen lunch' }).click();
    await lunch.getByText('Nothing logged yet.').waitFor();
    const day = (await app.call(user, 'GET', `/diary/days/${DAY}`)) as { entries: unknown[] };
    expect(day.entries).toEqual([]);
    expect(errors).toEqual([]);
    await close();
  });

  it('logs a weight and shows it in the trend chart', async () => {
    const user = await app.newUser();
    await consent(user);
    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/nutrition/weight`);
    await page.getByRole('heading', { level: 1, name: 'Weight' }).waitFor();
    await page.getByText('No weight in this period yet.').waitFor();

    await page.getByLabel('Weight (kg)').fill('72.4');
    await page.getByRole('button', { name: 'Save weight' }).click();
    await page.getByText('Weight saved.').waitFor();
    const chart = page.getByRole('img', { name: /^Weight from .*, days with a value: 1, trend now 72\.4 kg$/ });
    await chart.waitFor();
    await page.getByRole('region', { name: 'Logged values' }).getByText('72.4 kg').waitFor();

    const { items } = (await app.call(user, 'GET', `/body-metrics?kind=weight&from=2026-01-01&to=2027-12-31`)) as {
      items: { value: number; source: string }[];
    };
    expect(items).toEqual([expect.objectContaining({ value: 72.4, source: 'manual' })]);
    expect(errors).toEqual([]);
    await close();
  });

  it('creates, edits and deletes a custom food, and edits a logged amount from the food’s values', async () => {
    const user = await app.newUser();
    await consent(user);
    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/nutrition/custom-foods`);
    await page.getByText('You haven’t created any foods yet.').waitFor();
    await page.getByRole('link', { name: 'New food' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Test granola');
    await page.getByLabel('Energy (kcal)').fill('149');
    await page.getByLabel('Protein (g)').fill('12.3');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.waitForURL(/\/nutrition\/custom-foods$/);
    await page.getByRole('link', { name: /Test granola.*149 kcal per 100 g/ }).click();

    await page.getByRole('heading', { level: 1, name: 'Test granola' }).waitFor();
    await page.getByLabel('Name', { exact: true }).fill('Crunchy granola');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('link', { name: /Crunchy granola/ }).waitFor();

    // Log 1 g (1.49 kcal), then edit it to 100 g: the snapshot comes from the food, so 149 kcal, not 100.
    await page.goto(`${app.origin()}/nutrition/add?date=${DAY}&meal=breakfast`);
    await page.getByRole('region', { name: 'My foods' }).getByRole('link', { name: 'Crunchy granola' }).click();
    await page.getByRole('heading', { level: 1, name: 'Crunchy granola' }).waitFor();
    await page.getByLabel('Quantity').fill('1');
    await page.getByRole('button', { name: 'Add to diary' }).click();
    await page.waitForURL(new RegExp(`/nutrition\\?date=${DAY}$`));
    const breakfast = page.getByRole('region', { name: 'Breakfast' });
    await breakfast.getByText('1 kcal', { exact: true }).first().waitFor();

    await breakfast.getByRole('link', { name: /Crunchy granola/ }).click();
    await page.getByRole('heading', { level: 1, name: 'Crunchy granola' }).waitFor();
    await page.getByLabel('Grams').fill('100');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.waitForURL(new RegExp(`/nutrition\\?date=${DAY}$`));
    await breakfast.getByText('149 kcal', { exact: true }).first().waitFor();
    const day = (await app.call(user, 'GET', `/diary/days/${DAY}`)) as {
      entries: { foodSource: string; amount: number; nutrients: { energyKcal: number; protein: number } }[];
    };
    expect(day.entries).toEqual([
      expect.objectContaining({
        foodSource: 'custom',
        amount: 100,
        nutrients: expect.objectContaining({ energyKcal: 149, protein: 12.3 }),
      }),
    ]);

    await page.goto(`${app.origin()}/nutrition/custom-foods`);
    await page.getByRole('link', { name: /Crunchy granola/ }).click();
    await page.getByRole('heading', { level: 1, name: 'Crunchy granola' }).waitFor();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByRole('button', { name: 'Delete for good' }).click();
    await page.waitForURL(/\/nutrition\/custom-foods$/);
    await page.getByText('You haven’t created any foods yet.').waitFor();
    // The logged entry keeps its snapshot.
    await page.goto(`${app.origin()}/nutrition?date=${DAY}`);
    await page.getByRole('region', { name: 'Breakfast' }).getByText('149 kcal', { exact: true }).first().waitFor();
    expect(errors).toEqual([]);
    await close();
  });

  it('sends old food-search links to the search', async () => {
    const user = await app.newUser();
    const { page, close } = await app.open(user);
    await page.goto(`${app.origin()}/nutrition?q=Vollkornbrot`);
    await page.waitForURL(/\/nutrition\/foods\?q=Vollkornbrot$/);
    await page.getByRole('heading', { level: 1, name: 'Foods' }).waitFor();
    await close();
  });

  it('links to the consent when the health-data consent is missing', async () => {
    const user = await app.newUser();
    const { page, close } = await app.open(user, 'de-DE');
    await page.goto(`${app.origin()}/nutrition?date=${DAY}`);
    await page.getByRole('heading', { level: 1, name: 'Tagebuch' }).waitFor();
    const hint = page.getByRole('status').filter({ hasText: 'Gesundheitsdaten' });
    await hint.getByRole('link', { name: 'Einwilligung verwalten' }).waitFor();
    expect(await hint.getByRole('link').getAttribute('href')).toBe('/profile#consent-title');
    await close();
  });

  it('defaults OFF products by portion vs package-only, supports quick-pick fractions and remembers last logged', async () => {
    const user = await app.newUser();
    await consent(user);
    const { page, errors, close } = await app.open(user);

    // 1. OFF product with both portion (60 g) and package (500 g): defaults to 1 portion.
    await page.goto(`${app.origin()}/nutrition/log/off/3229820019307?date=${DAY}&meal=breakfast&via=barcode`);
    await page.getByRole('heading', { level: 1, name: "Flocons d'avoine" }).waitFor();
    expect(await page.getByLabel('Unit').inputValue()).toBe('portion');
    expect(await page.getByLabel('Quantity').inputValue()).toBe('1');
    await page.getByText('60 g', { exact: true }).waitFor();

    // Switch to package and click ½ -> logs 250 g (0.5 package) and half the package nutrients (362 * 2.5 = 905 kcal).
    await page.getByLabel('Unit').selectOption('package');
    await page.getByRole('button', { name: '½' }).click();
    expect(await page.getByLabel('Quantity').inputValue()).toBe('0.5');
    expect(await page.getByRole('button', { name: '½' }).getAttribute('aria-pressed')).toBe('true');
    await page.getByText('250 g', { exact: true }).waitFor();
    await page.getByText('905 kcal', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Add to diary' }).click();
    await page.waitForURL(new RegExp(`/nutrition\\?date=${DAY}$`));

    const breakfast = page.getByRole('region', { name: 'Breakfast' });
    await breakfast.getByText('0.5 × 1 package (250 g)').waitFor();

    // Opening the same product again defaults to 0.5 package (remembered from last-logged).
    await page.goto(`${app.origin()}/nutrition/log/off/3229820019307?date=${DAY}&meal=breakfast&via=barcode`);
    await page.getByRole('heading', { level: 1, name: "Flocons d'avoine" }).waitFor();
    expect(await page.getByLabel('Unit').inputValue()).toBe('package');
    expect(await page.getByLabel('Quantity').inputValue()).toBe('0.5');
    expect(await page.getByRole('button', { name: '½' }).getAttribute('aria-pressed')).toBe('true');

    // 2. OFF product with ONLY package (400 g Nutella, no portion): defaults to 100 g, NOT 1 package.
    await page.goto(`${app.origin()}/nutrition/log/off/3017620422003?date=${DAY}&meal=snack&via=barcode`);
    await page.getByRole('heading', { level: 1, name: 'Nutella' }).waitFor();
    expect(await page.getByLabel('Unit').inputValue()).toBe('base');
    expect(await page.getByLabel('Quantity').inputValue()).toBe('100');
    expect(await page.getByRole('group', { name: 'Quick serving amounts' }).count()).toBe(0);

    // "Whole package" picks 1 × the 400 g package in one tap (issue #676).
    const wholePackage = page.getByRole('button', { name: /^Whole package/ });
    expect(await wholePackage.getAttribute('aria-pressed')).toBe('false');
    await wholePackage.click();
    expect(await page.getByLabel('Unit').inputValue()).toBe('package');
    expect(await page.getByLabel('Quantity').inputValue()).toBe('1');
    expect(await wholePackage.getAttribute('aria-pressed')).toBe('true');
    await page
      .getByRole('definition')
      .filter({ hasText: /^400 g$/ })
      .waitFor();

    // Choose package + ¼ -> logs 100 g (0.25 package) and displays 0.25 (not rounded to 0.3).
    await page.getByRole('button', { name: '¼' }).click();
    expect(await page.getByLabel('Quantity').inputValue()).toBe('0.25');
    expect(await page.getByRole('button', { name: '¼' }).getAttribute('aria-pressed')).toBe('true');
    await page.getByText('100 g', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Add to diary' }).click();
    await page.waitForURL(new RegExp(`/nutrition\\?date=${DAY}$`));

    const snack = page.getByRole('region', { name: 'Snacks' });
    await snack.getByText('0.25 × 1 package (100 g)').waitFor();

    // 3. Typing an ASCII fraction ("1/2") in the quantity field logs half a serving (Tuc Original: 30 g portion -> 15 g).
    await page.goto(`${app.origin()}/nutrition/log/off/5410041001204?date=${DAY}&meal=lunch`);
    await page.getByRole('heading', { level: 1, name: 'Tuc Original' }).waitFor();
    expect(await page.getByLabel('Unit').inputValue()).toBe('portion');
    await page.getByLabel('Quantity').fill('1/2');
    expect(await page.getByRole('button', { name: '½' }).getAttribute('aria-pressed')).toBe('true');
    await page.getByText('15 g', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Add to diary' }).click();
    await page.waitForURL(new RegExp(`/nutrition\\?date=${DAY}$`));

    const lunch = page.getByRole('region', { name: 'Lunch' });
    await lunch.getByText('0.5 × 1 portion (15 g)').waitFor();

    const day = (await app.call(user, 'GET', `/diary/days/${DAY}`)) as {
      entries: { foodRef: string; amount: number; servingUnit: string; servingCount: number }[];
    };
    expect(day.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ foodRef: '3229820019307', amount: 250, servingUnit: 'package', servingCount: 0.5 }),
        expect.objectContaining({ foodRef: '3017620422003', amount: 100, servingUnit: 'package', servingCount: 0.25 }),
        expect.objectContaining({ foodRef: '5410041001204', amount: 15, servingUnit: 'portion', servingCount: 0.5 }),
      ]),
    );

    expect(errors).toEqual([]);
    await close();
  });
});
