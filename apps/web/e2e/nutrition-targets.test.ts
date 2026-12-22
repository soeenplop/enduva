// The diary's daily targets (tasks 3.5, 3.6) end to end: what is missing links to where it is given, a goal set on the
// goal page and a logged weight make the day view show the totals against the targets from the API; a medication
// period added on the goal page adjusts them (#488); a measured goal shows the active energy it counts (#496); the
// target's breakdown explains it (#654).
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
    await page.getByText('Advanced settings', { exact: true }).click();
    await page.getByLabel('Activity energy').selectOption('estimate');
    await page.getByLabel('Activity level').selectOption('moderate');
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
    expect(goal).toMatchObject({ goal: 'lose', paceKgPerWeek: 0.5, activitySource: 'estimate', proteinGPerKg: 2 });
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

    // The breakdown (#654) explains the target with the API's numbers.
    await totals.getByText('How is this target calculated?').click();
    const breakdown = totals.locator('[data-target="breakdown"]');
    await breakdown.getByText(/^Mifflin–St Jeor: 80 kg, 180 cm, \d+ years, male$/).waitFor();
    await breakdown.getByText('Moderately active: × 1.55').waitFor();
    await breakdown.getByText('Lose 0.5 kg per week (7,700 kcal per kg)').waitFor();
    await breakdown.locator('[data-breakdown="goal"]').getByText('-550 kcal').waitFor();
    await breakdown
      .locator('[data-breakdown="total"]')
      .getByText(`${n(target.totalKcal)} kcal`)
      .waitFor();
    expect(await breakdown.locator('[data-breakdown="floor"]').count()).toBe(0);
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
      activitySource: 'estimate',
      activityLevel: 'light',
      proteinGPerKg: 1.85,
      fatShare: 0.325,
    };
    await app.call(user, 'PUT', '/nutrition/goal', stored);
    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/nutrition/goal`);
    await page.getByText('Advanced settings', { exact: true }).click();
    await page.getByLabel('Fat (% of calories, optional)').and(page.locator('[value="32.5"]')).waitFor();
    await page.getByLabel('Activity level').selectOption('active');
    await page.getByRole('button', { name: 'Save goal' }).click();
    await page.getByText('Goal saved.').waitFor();
    expect(await app.call(user, 'GET', '/nutrition/goal')).toMatchObject({ ...stored, activityLevel: 'active' });
    await page.getByRole('button', { name: 'Delete nutrition goal' }).click();
    await page.getByRole('heading', { name: 'Set your goal' }).waitFor();
    expect(await page.getByText('Goal saved.').count()).toBe(0);
    expect(await page.getByLabel(/^Goal/).inputValue()).toBe('maintain');
    expect(errors).toEqual([]);
    await close();
  });

  it('adds a medication period on the goal page and shows the adjusted target (#488)', async () => {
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
    await app.call(user, 'PUT', '/nutrition/goal', {
      goal: 'lose',
      paceKgPerWeek: 0.5,
      activitySource: 'estimate',
      activityLevel: 'moderate',
    });
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    await app.call(
      user,
      'POST',
      '/body-metrics',
      { kind: 'weight', value: 80, measuredAt: yesterday, timeZone: 'UTC', source: 'manual', externalId: null },
      201,
    );
    const date = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(
      new Date(),
    );
    const before = (await app.call(user, 'GET', `/nutrition/targets?date=${date}`)) as {
      target: { totalKcal: number };
    };
    const { page, errors, close } = await app.open(user);

    await page.goto(`${app.origin()}/nutrition/goal`);
    const section = page.getByRole('region', { name: 'Medication' });
    await section.getByText('Enduva gives no medical advice', { exact: false }).waitFor();
    await section.getByText('No medication recorded.').waitFor();
    await section.getByRole('button', { name: 'Add medication' }).click();
    const form = section.getByRole('form', { name: 'New medication' });
    await form.getByLabel('Active substance').selectOption('tirzepatide');
    await form.getByLabel('Dose', { exact: true }).fill('2.5');
    await form.getByLabel('How often').selectOption('weekly');
    await form.getByLabel('Effect on your calorie target').selectOption('fixed');
    await form.getByLabel('kcal per day (−1500 to 1500)').fill('-300');
    await form.getByRole('button', { name: 'Save medication' }).click();
    await section.getByText('Medication saved.').waitFor();
    await section.getByText('Tirzepatide · 2.5 mg, weekly').waitFor();
    await section.getByText('Active today').waitFor();

    const n = (value: number) => new Intl.NumberFormat('en-US').format(value);
    const adjusted = before.target.totalKcal - 300;
    const today = page.getByRole('region', { name: 'Today’s targets' });
    await today.getByText('Adjusted by -300 kcal for your medication.').waitFor();
    await today
      .locator('[data-target="energyKcal"]')
      .getByText(`${n(adjusted)} kcal`, { exact: true })
      .waitFor();

    const periods = (await app.call(user, 'GET', '/nutrition/medications')) as { items: unknown[] };
    expect(periods.items).toEqual([
      expect.objectContaining({ substance: 'tirzepatide', doseAmount: 2.5, effect: 'fixed', effectValue: -300 }),
    ]);

    await page.getByRole('navigation', { name: 'Nutrition pages' }).getByRole('link', { name: 'Diary' }).click();
    const totals = page.getByRole('region', { name: 'Day totals' });
    await totals.getByText(`of ${n(adjusted)} kcal`).waitFor();
    await totals.getByText('Adjusted by -300 kcal for your medication.').waitFor();
    expect(errors).toEqual([]);
    await close();
  });

  it('measures activity energy: hides the activity level and shows the active calories counted (#496)', async () => {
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
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    await app.call(
      user,
      'POST',
      '/body-metrics',
      { kind: 'weight', value: 80, measuredAt: yesterday, timeZone: 'UTC', source: 'manual', externalId: null },
      201,
    );
    const date = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(
      new Date(),
    );
    await app.call(user, 'PUT', '/nutrition/active-energy', { days: [{ date, kcal: 600 }] }, 204);
    const { page, errors, close } = await app.open(user);

    await page.goto(`${app.origin()}/nutrition/goal`);
    await page.getByLabel(/^Goal/).selectOption('maintain');
    await page.getByText('Advanced settings', { exact: true }).click();
    await page.getByLabel('Activity energy').selectOption('measure');
    expect(await page.getByLabel('Activity level').count()).toBe(0);
    await page.getByLabel('Active calories counted: 70 %').fill('50');
    await page.getByLabel('Active calories counted: 50 %').waitFor();
    await page.getByLabel('Average over').selectOption('1');
    await page.getByRole('button', { name: 'Save goal' }).click();
    await page.getByText('Goal saved.').waitFor();
    expect(await app.call(user, 'GET', '/nutrition/goal')).toMatchObject({
      activitySource: 'measure',
      activeEnergyShare: 0.5,
      activeEnergyWindowDays: 1,
    });

    const line = 'Active calories today: 600 kcal; 50 % counted: +300 kcal.';
    const today = page.getByRole('region', { name: 'Today’s targets' });
    await today.getByText(line).waitFor();
    await page.getByRole('navigation', { name: 'Nutrition pages' }).getByRole('link', { name: 'Diary' }).click();
    await page.getByRole('region', { name: 'Day totals' }).getByText(line).waitFor();
    expect(errors).toEqual([]);
    await close();
  });
});
