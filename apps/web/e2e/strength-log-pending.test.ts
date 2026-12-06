// Web workout logging (task 2.5): while Finish is pending the logger is locked, so no edit can be lost when the
// pushed snapshot succeeds and the draft is dropped.
import { consentVersions } from '@enduva/contracts';
import { describe, expect, it } from 'vitest';
import { stack, strengthApp } from './strength-app';

const app = strengthApp();

describe.skipIf(stack === undefined)(`pending finish (local Supabase${stack ? '' : ': SKIPPED, not running'})`, () => {
  it('locks the workout while it is being saved', async () => {
    const user = await app.newUser();
    await app.call(user, 'PUT', '/me/consents/health_data', {
      granted: true,
      consentVersion: consentVersions.health_data,
      source: 'web',
    });
    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/strength/log`);
    await page.getByRole('button', { name: 'Start empty workout' }).click();
    await page.getByLabel('Title').fill('Late night');
    await page.getByRole('button', { name: 'Discard workout' }).click();

    // Hold the push until the lock has been checked.
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/_serverFn/**', async (route) => {
      if (route.request().method() === 'POST') await released;
      await route.continue();
    });
    await page.getByRole('button', { name: 'Finish workout' }).click();
    await page.getByRole('button', { name: 'Saving…' }).waitFor();
    for (const control of [
      page.getByLabel('Title'),
      page.getByLabel('Find exercise'),
      page.getByRole('button', { name: 'Discard for good' }),
    ]) {
      expect(await control.isDisabled()).toBe(true);
    }
    release();

    await page.waitForURL(/\/strength\/workouts\/[0-9a-f-]{36}$/);
    await page.getByRole('heading', { level: 1, name: 'Late night' }).waitFor();
    expect(errors).toEqual([]);
    await close();
  });
});
