// The diary (task 3.6) end to end, against the API and the BLS fixtures of supabase/seeds: log a food from the search
// by serving, quick-add calories and macros, delete an entry, log a weight and see it in the chart, and the hint that
// links to the consent when the health-data consent is missing.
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
    await expect.poll(() => first.textContent()).toMatch(/^Wholemeal bread/);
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
});
