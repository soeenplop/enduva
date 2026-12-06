// The food search (task 3.1) end to end, with the BLS fixture of supabase/seeds/bls-fixture.sql: "Vollkornbrot" in
// the German app and "whole grain bread" in the English one find BLS foods, and the BLS attribution is shown with the
// results and on the food.
import { describe, expect, it } from 'vitest';
import { stack, strengthApp } from './strength-app';

const app = strengthApp();

describe.skipIf(stack === undefined)(`food search (local Supabase${stack ? '' : ': SKIPPED, not running'})`, () => {
  it('finds whole grain bread in English and shows the food with its attribution', async () => {
    const user = await app.newUser();
    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/`);
    await page.getByRole('link', { name: 'Nutrition' }).first().click();
    await page.getByRole('heading', { level: 1, name: 'Nutrition' }).waitFor();

    const search = page.getByRole('search', { name: 'Search foods' });
    await search.getByLabel('Food').fill('whole grain bread');
    await search.getByRole('button', { name: 'Search' }).click();
    await page.waitForURL(/q=whole/);
    const results = page.getByRole('region', { name: 'Foods' });
    const first = results.getByRole('link').first();
    await expect.poll(() => first.textContent()).toMatch(/^Wholemeal bread.*kcal per 100 g/);
    const credit = page.getByRole('complementary', { name: 'Data source' });
    await credit.getByRole('link', { name: /Bundeslebensmittelschlüssel \(BLS\) 4\.0, Max Rubner-Institut/ }).waitFor();
    await credit.getByRole('link', { name: 'Licence: CC BY 4.0' }).waitFor();

    await first.click();
    await page.getByRole('heading', { level: 1, name: 'Wholemeal bread' }).waitFor();
    await page.getByRole('heading', { name: 'Nutrients per 100 g' }).waitFor();
    await page.getByText('1 slice = 45 g').waitFor();
    await page
      .getByRole('complementary', { name: 'Data source' })
      .getByRole('link', { name: /Max Rubner-Institut/ })
      .waitFor();
    expect(errors).toEqual([]);
    await close();
  });

  it('finds Vollkornbrot in the German app', async () => {
    const user = await app.newUser();
    const { page, close } = await app.open(user, 'de-DE');
    await page.goto(`${app.origin()}/nutrition?q=Vollkornbrot`);
    const results = page.getByRole('region', { name: 'Lebensmittel' });
    await expect.poll(() => results.getByRole('link').first().textContent()).toMatch(/^Vollkornbrot\d/);
    await page
      .getByRole('complementary', { name: 'Datenquelle' })
      .getByRole('link', { name: /Quelle: Bundeslebensmittelschlüssel/ })
      .waitFor();

    await results.getByRole('link').first().click();
    await page.getByRole('heading', { level: 1, name: /^Vollkornbrot/ }).waitFor();
    await page.getByRole('link', { name: 'Zurück zur Suche' }).waitFor();
    await page
      .getByRole('complementary', { name: 'Datenquelle' })
      .getByRole('link', { name: /Quelle: Bundeslebensmittelschlüssel \(BLS\) 4\.0, Max Rubner-Institut/ })
      .waitFor();
    await close();
  });
});
