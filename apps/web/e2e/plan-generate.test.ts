// AI plan generation (#652) end to end, against a stand-in for the model provider: the plan page leads to the form,
// the generated plan shows by week as a draft (#695) that no other page lists, discarding deletes it (also before a
// retry), a draft left behind is offered again, keeping it opens its first week in the calendar, and a missing AI
// consent shows the consent prompt.
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { consentVersions } from '@enduva/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { stack, strengthApp, type User } from './strength-app';

const MONDAY = '2030-01-07';
const run = (day: number, title: string, durationMin: number, distanceKm: number | null) => ({
  day,
  kind: 'endurance',
  sport: 'run',
  title,
  notes: null,
  durationMin,
  distanceKm,
  zone: 2,
});
/** Two weeks of three runs, within 4 hours a week and a gentle build-up. */
const PLAN = {
  name: 'Base Builder',
  weeks: [
    { sessions: [run(1, 'Easy run', 40, 6), run(3, 'Tempo run', 45, null), run(6, 'Long run', 60, 10)] },
    { sessions: [run(1, 'Easy run', 45, 7), run(3, 'Tempo run', 50, null), run(6, 'Long run', 70, 12)] },
  ],
};

let generations = 0;
// The OpenAI Responses API as the API's provider SDK reads it.
const provider = createServer((req, res) => {
  req.resume();
  generations++;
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
          content: [{ type: 'output_text', text: JSON.stringify(PLAN), annotations: [] }],
        },
      ],
      usage: { input_tokens: 100, output_tokens: 50 },
    }),
  );
});
provider.listen(0, '127.0.0.1');
await once(provider, 'listening');
afterAll(() => void provider.close());

const app = strengthApp({
  OPENAI_API_KEY: 'e2e',
  OPENAI_BASE_URL: `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`,
  AI_MODEL_FAST: 'e2e-model',
  AI_MODEL_SMART: 'e2e-model',
  AI_MODEL_VISION: 'e2e-model',
});

const consent = async (user: User, purposes: readonly ('health_data' | 'ai_coach')[]) => {
  for (const purpose of purposes)
    await app.call(user, 'PUT', `/me/consents/${purpose}`, {
      granted: true,
      consentVersion: consentVersions[purpose],
      source: 'web',
    });
};
const planNames = async (user: User) =>
  ((await app.call(user, 'GET', '/plans')) as { items: { name: string; source: string; status: string }[] }).items;
const draftName = async (user: User) =>
  ((await app.call(user, 'GET', '/plans/draft')) as { plan?: { name: string } }).plan?.name;

describe.skipIf(stack === undefined)(
  `AI plan generation (local Supabase${stack ? '' : ': SKIPPED, not running'})`,
  () => {
    it('previews a generated plan, discards it, retries and keeps it', async () => {
      const user = await app.newUser();
      await consent(user, ['health_data', 'ai_coach']);
      const { page, errors, close } = await app.open(user);
      await page.goto(`${app.origin()}/plan`);
      await page.getByRole('link', { name: 'Create plan' }).click();
      await page.getByRole('heading', { level: 1, name: 'Create a training plan with AI' }).waitFor();

      await page.getByLabel('Start date').fill(MONDAY);
      await page.getByLabel('Weeks').selectOption('2');
      await page.getByLabel('Goal (optional)').fill('Run 10 km');
      const submit = page.getByRole('button', { name: 'Create plan', exact: true });
      await expect.poll(() => submit.isEnabled()).toBe(true);
      await submit.click();
      await page.getByRole('heading', { level: 2, name: 'Base Builder' }).waitFor({ timeout: 30_000 });
      const week2 = page.getByRole('region', { name: 'Week 2' });
      await week2.getByText('Long run').waitFor();
      expect(await week2.getByText('70 min · 12 km').isVisible()).toBe(true);
      expect(await page.getByRole('region', { name: 'Week 3' }).count()).toBe(0);
      // A draft: saved, but in no list until it is kept.
      expect(await planNames(user)).toEqual([]);
      expect(await draftName(user)).toBe('Base Builder');

      // Retry: the first draft is deleted before the next one is generated.
      await page.getByRole('button', { name: 'Discard and try again' }).click();
      await expect.poll(() => generations).toBe(2);
      await page.getByRole('heading', { level: 2, name: 'Base Builder' }).waitFor();
      expect(await draftName(user)).toBe('Base Builder');

      await page.getByRole('button', { name: 'Discard', exact: true }).click();
      await page.getByRole('heading', { level: 2, name: 'Base Builder' }).waitFor({ state: 'detached' });
      expect(await draftName(user)).toBeUndefined();

      // Leaving with a draft on screen keeps it out of the calendar and offers it again on the next visit.
      await submit.click();
      await page.getByRole('heading', { level: 2, name: 'Base Builder' }).waitFor({ timeout: 30_000 });
      await page.getByRole('link', { name: 'Back to the plan' }).click();
      await page.waitForURL(`${app.origin()}/plan`);
      expect(await planNames(user)).toEqual([]);
      await page.goto(`${app.origin()}/plan/new`);
      await page.getByRole('heading', { level: 2, name: 'A plan you haven’t kept yet' }).waitFor();
      await page.getByRole('button', { name: 'Continue' }).click();
      await page.getByRole('button', { name: 'Keep plan' }).click();
      await page.waitForURL(`${app.origin()}/plan?week=${MONDAY}`);
      await page.getByRole('listitem', { name: 'Monday, January 7', exact: true }).getByText('Easy run').waitFor();
      expect(await planNames(user)).toMatchObject([{ name: 'Base Builder', source: 'ai', status: 'active' }]);
      expect(await draftName(user)).toBeUndefined();
      expect(errors).toEqual([]);
      await close();
    });

    it('discards a draft left behind', async () => {
      const user = await app.newUser();
      await consent(user, ['health_data', 'ai_coach']);
      const { page, errors, close } = await app.open(user);
      await page.goto(`${app.origin()}/plan/new`);
      const submit = page.getByRole('button', { name: 'Create plan', exact: true });
      await page.getByLabel('Start date').fill(MONDAY);
      await page.getByLabel('Weeks').selectOption('2');
      await expect.poll(() => submit.isEnabled()).toBe(true);
      await submit.click();
      await page.getByRole('heading', { level: 2, name: 'Base Builder' }).waitFor({ timeout: 30_000 });
      await page.reload();
      await page.getByRole('heading', { level: 2, name: 'A plan you haven’t kept yet' }).waitFor();
      await page.getByRole('button', { name: 'Discard', exact: true }).click();
      await submit.waitFor();
      expect(await draftName(user)).toBeUndefined();
      expect(await planNames(user)).toEqual([]);
      expect(errors).toEqual([]);
      await close();
    });

    it('asks for the AI consent', async () => {
      const user = await app.newUser();
      await consent(user, ['health_data']);
      const { page, errors, close } = await app.open(user);
      await page.goto(`${app.origin()}/plan/new`);
      const submit = page.getByRole('button', { name: 'Create plan', exact: true });
      await expect.poll(() => submit.isEnabled()).toBe(true);
      // Creating a plan is part of the week plan section, so its nav entry stays current (#653).
      const navEntry = page.getByRole('navigation', { name: 'App' }).getByRole('link', { name: 'Week plan' });
      expect(await navEntry.getAttribute('aria-current')).toBe('page');
      await submit.click();
      const alert = page.getByRole('alert');
      await alert.getByText('Creating plans needs your consent', { exact: false }).waitFor();
      expect(await alert.getByRole('link', { name: 'Manage consent' }).isVisible()).toBe(true);
      expect(await planNames(user)).toEqual([]);
      expect(errors).toEqual([]);
      await close();
    });
  },
);
