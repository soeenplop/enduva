// The food search (tasks 3.1, 3.2) end to end, with the BLS and OFF fixtures of supabase/seeds: "Vollkornbrot" in the
// German app and "whole grain bread" in the English one find BLS foods, a brand finds Open Food Facts products, a
// barcode opens the product, and each dataset's attribution is shown with the results and on the food.
import { describe, expect, it } from 'vitest';
import { stack, strengthApp } from './strength-app';

const app = strengthApp();

describe.skipIf(stack === undefined)(`food search (local Supabase${stack ? '' : ': SKIPPED, not running'})`, () => {
  it('finds whole grain bread in English and shows the food with its attribution', async () => {
    const user = await app.newUser();
    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/`);
    await page.getByRole('link', { name: 'Nutrition' }).first().click();
    await page.getByRole('heading', { level: 1, name: 'Diary' }).waitFor();
    await page
      .getByRole('navigation', { name: 'Nutrition pages' })
      .getByRole('link', { name: 'Foods', exact: true })
      .click();
    await page.getByRole('heading', { level: 1, name: 'Foods' }).waitFor();

    const search = page.getByRole('search', { name: 'Search foods' });
    await search.getByLabel('Food').fill('whole grain bread');
    await search.getByRole('button', { name: 'Search' }).click();
    await page.waitForURL(/q=whole/);
    const results = page.getByRole('region', { name: 'Foods' });
    const first = results.getByRole('link').first();
    await expect.poll(() => first.textContent()).toMatch(/Wholemeal bread\s*BLS · 1 slice · 45 g\s*210 kcal per 100 g/);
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
    await page.goto(`${app.origin()}/nutrition/foods?q=Vollkornbrot`);
    const results = page.getByRole('region', { name: 'Lebensmittel' });
    await expect
      .poll(() => results.getByRole('link').first().textContent())
      .toMatch(/Vollkornbrot\s*BLS · 1 Scheibe · 45 g\s*210 kcal pro 100 g/);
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

  it('finds Open Food Facts products by brand and opens one by barcode, with the ODbL attribution', async () => {
    const user = await app.newUser();
    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/nutrition/foods?q=haferdrink`);
    const results = page.getByRole('region', { name: 'Foods' });
    await expect.poll(() => results.getByRole('link').first().textContent()).toMatch(/Danone.*kcal per 100 ml/);
    const credit = page.getByRole('complementary', { name: 'Data source' });
    await credit.getByRole('link', { name: 'Source: Open Food Facts, © Open Food Facts contributors' }).waitFor();
    await credit.getByRole('link', { name: 'Licence: ODbL 1.0' }).waitFor();
    await credit.getByRole('link', { name: 'Contents: DbCL 1.0' }).waitFor();
    await credit.getByRole('link', { name: 'Data sources and licences' }).waitFor();

    const search = page.getByRole('search', { name: 'Search foods' });
    await search.getByLabel('Food').fill('3017620422003');
    await search.getByRole('button', { name: 'Search' }).click();
    await page.waitForURL(/\/nutrition\/foods\/off\/3017620422003$/);
    await page.getByRole('heading', { level: 1, name: 'Nutella' }).waitFor();
    await page.getByText('Ferrero · 400 g e').waitFor();
    await page
      .getByRole('complementary', { name: 'Data source' })
      .getByRole('link', { name: 'Licence: ODbL 1.0' })
      .waitFor();
    expect(errors).toEqual([]);
    await close();
  });
});
