// The diary's daily targets (tasks 3.5, 3.6) end to end: what is missing links to where it is given, a goal set on the
// goal page and a logged weight make the day view show the totals against the targets from the API.
import { consentVersions } from '@enduva/contracts';
import { describe, expect, it } from 'vitest';
import { stack, strengthApp } from './strength-app';

const app = strengthApp();

describe.skipIf(stack === undefined)(`diary targets (local Supabase${stack ? '' : ': SKIPPED, not running'})`, () => {
  it('sets a goal, logs a weight and shows the totals against the targets', async () => {
    const user = await app.newUser();
    await app.call(user, 'PUT', '/me/consents/health_data', {
      granted: true,
      consentVersion: consentVersions.health_data,
      source: 'web',
    });
    const headers = { authorization: `Bearer ${user.accessToken}` };
    const me = await fetch(`${app.apiUrl()}/v1/me`, { headers });
    const patched = await fetch(`${app.apiUrl()}/v1/me`, {
      method: 'PATCH',
      headers: { ...headers, 'content-type': 'application/json', 'if-match': me.headers.get('etag') ?? '' },
      body: JSON.stringify({ birthDate: '1990-05-01', heightCm: 180, sex: 'male' }),
    });
    expect(patched.status).toBe(200);
    const { page, errors, close } = await app.open(user);

    await page.goto(`${app.origin()}/nutrition`);
    const totals = page.getByRole('region', { name: 'Day totals' });
    const missing = totals.getByRole('status');
    await missing.getByRole('link', { name: 'Your goal' }).waitFor();
    await missing.getByRole('link', { name: 'Your weight: log one' }).waitFor();
    expect(await missing.getByRole('link').count()).toBe(2);

    await missing.getByRole('link', { name: 'Your goal' }).click();
    await page.getByRole('heading', { level: 1, name: 'Goal' }).waitFor();
    await page.getByLabel(/^Goal/).selectOption('lose');
    await page.getByLabel('Pace (kg per week)').fill('0.5');
    await page.getByLabel('Activity level').selectOption('moderate');
    await page.getByLabel('Training energy').selectOption('off');
    await page.getByLabel('Protein (g per kg body weight, optional)').fill('2');
    await page.getByRole('button', { name: 'Save goal' }).click();
    await page.getByText('Goal saved.').waitFor();
    const today = page.getByRole('region', { name: 'Today’s targets' });
    await today.getByRole('link', { name: 'Your weight: log one' }).click();

    await page.getByRole('heading', { level: 1, name: 'Weight' }).waitFor();
    await page.getByLabel('Weight (kg)').fill('80');
    await page.getByRole('button', { name: 'Save weight' }).click();
    await page.getByText('Weight saved.').waitFor();

    const goal = (await app.call(user, 'GET', '/nutrition/goal')) as Record<string, unknown>;
    expect(goal).toMatchObject({ goal: 'lose', paceKgPerWeek: 0.5, dynamicMode: 'off', proteinGPerKg: 2 });
    const date = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(
      new Date(),
    );
    const { target } = (await app.call(user, 'GET', `/nutrition/targets?date=${date}`)) as {
      target: { totalKcal: number; proteinG: number; carbsG: number; fatG: number };
    };
    expect(target.proteinG).toBe(160);

    await page.getByRole('navigation', { name: 'Nutrition pages' }).getByRole('link', { name: 'Diary' }).click();
    const n = (value: number) => new Intl.NumberFormat('en-US').format(value);
    await totals.getByText(`of ${n(target.totalKcal)} kcal`).waitFor();
    await totals.getByText(`of ${n(target.proteinG)} g`).waitFor();
    await totals.getByText(`of ${n(target.carbsG)} g`).waitFor();
    await totals.getByText(`of ${n(target.fatG)} g`).waitFor();
    await totals.getByRole('progressbar', { name: 'Energy: 0 % of the target' }).waitFor();
    expect(await totals.getByRole('status').count()).toBe(0);
    expect(errors).toEqual([]);
    await close();
  });

  it('saves an unrelated change to a goal with off-step decimals, keeping them', async () => {
    const user = await app.newUser();
    await app.call(user, 'PUT', '/me/consents/health_data', {
      granted: true,
      consentVersion: consentVersions.health_data,
      source: 'web',
    });
    const stored = {
      goal: 'lose',
      paceKgPerWeek: 0.33,
      activityLevel: 'light',
      dynamicMode: 'partial',
      proteinGPerKg: 1.85,
      fatShare: 0.325,
    };
    await app.call(user, 'PUT', '/nutrition/goal', stored);
    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/nutrition/goal`);
    await page.getByLabel('Fat (% of calories, optional)').and(page.locator('[value="32.5"]')).waitFor();
    await page.getByLabel('Activity level').selectOption('active');
    await page.getByRole('button', { name: 'Save goal' }).click();
    await page.getByText('Goal saved.').waitFor();
    expect(await app.call(user, 'GET', '/nutrition/goal')).toMatchObject({ ...stored, activityLevel: 'active' });
    expect(errors).toEqual([]);
    await close();
  });
});
