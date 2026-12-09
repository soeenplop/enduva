// The overall AI analysis (#520) end to end: the production build, the built API and the built worker against a
// stand-in for the model provider. A version is generated (pending, then ready with every part and the "not medical
// advice" note), a second one is generated, the older one is opened from the history, the daily quota is named, and a
// missing AI consent links to the consent settings.
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { consentVersions } from '@enduva/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startWorker } from './local-stack';
import { stack, strengthApp, type User } from './strength-app';

let calls = 0;
// The OpenAI Responses API as the worker's provider SDK reads it. Each answer names its number, so versions differ;
// it answers after a moment so the page shows the pending state first.
const provider = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    calls += 1;
    const text = JSON.stringify({
      assessment: `Assessment number ${calls}: fitness is rising steadily.`,
      risks: ['Monotony is high.'],
      focus: 'Keep the easy volume.',
      training: ['Add one rest day.', 'Keep long runs easy.'],
      nutrition: [],
    });
    setTimeout(() => {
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
    }, 1_500);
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
const app = strengthApp({ ...AI_ENV, AI_DAILY_QUOTA: '2' });

let stopWorker: (() => Promise<void>) | undefined;
beforeAll(async () => {
  if (stack === undefined) return;
  stopWorker = (await startWorker(stack, AI_ENV)).stop;
});
afterAll(async () => {
  await stopWorker?.();
  provider.close();
});

async function newUser(...purposes: ('health_data' | 'ai_coach')[]): Promise<User> {
  const user = await app.newUser();
  for (const purpose of purposes)
    await app.call(user, 'PUT', `/me/consents/${purpose}`, {
      granted: true,
      consentVersion: consentVersions[purpose],
      source: 'web',
    });
  return user;
}

describe.skipIf(stack === undefined)(
  `overall AI analysis (local Supabase${stack ? '' : ': SKIPPED, not running'})`,
  () => {
    it('generates versions, shows every part, opens an older one and names the quota', async () => {
      const user = await newUser('health_data', 'ai_coach');
      const { page, errors, close } = await app.open(user);
      await page.goto(`${app.origin()}/strength`);
      await page.getByRole('link', { name: 'AI analysis' }).first().click();
      await page.getByRole('heading', { level: 1, name: 'AI analysis' }).waitFor();
      await page.getByRole('heading', { name: 'No analysis yet' }).waitFor();

      const generate = page.getByRole('button', { name: 'Generate new analysis' });
      await generate.click();
      await page.getByRole('status').filter({ hasText: 'The analysis is being written' }).waitFor();
      expect(await generate.isDisabled()).toBe(true);
      await page.getByText('Assessment number 1', { exact: false }).waitFor({ timeout: 30_000 });
      for (const name of [
        'State and trends',
        'Risks',
        'Focus for the next 1–2 weeks',
        'Training recommendations',
        'Nutrition recommendations',
      ])
        await page.getByRole('heading', { level: 3, name }).waitFor();
      await page.getByRole('listitem').filter({ hasText: 'Monotony is high.' }).waitFor();
      await page.getByText('No nutrition recommendations', { exact: false }).waitFor();
      await page.getByText('AI-generated. Not medical advice.').waitFor();

      // A second version; the history lists both, newest first, with the model and prompt version.
      await generate.click();
      await page.getByText('Assessment number 2', { exact: false }).waitFor({ timeout: 30_000 });
      const history = page.getByRole('region', { name: 'History' });
      const entries = history.getByRole('link');
      await expect.poll(() => entries.count()).toBe(2);
      expect(await entries.first().getAttribute('aria-current')).toBe('page');
      expect(await entries.nth(1).textContent()).toContain('e2e-model');

      // The older version opens from the history and links back to the latest.
      await entries.nth(1).click();
      await page.getByText('This is an older version.').waitFor();
      await page.getByText('Assessment number 1', { exact: false }).waitFor();
      expect(await entries.nth(1).getAttribute('aria-current')).toBe('page');
      await page.getByRole('link', { name: 'Show the latest' }).click();
      await page.getByText('Assessment number 2', { exact: false }).waitFor();

      // Two of two for today: the next one is refused with the quota message.
      await generate.click();
      await page.getByRole('alert').filter({ hasText: "You've reached today's limit for AI analyses" }).waitFor();
      expect(errors).toEqual([]);
      await close();
    });

    it('links to the consent settings without the AI consent and without health data processing', async () => {
      const withoutAi = await newUser('health_data');
      const german = await app.open(withoutAi, 'de-DE');
      await german.page.goto(`${app.origin()}/analysis`);
      await german.page.getByText('Einwilligung zu „KI-Trainingsanalyse und Coach“', { exact: false }).waitFor();
      expect(await german.page.getByRole('button', { name: 'Neue Analyse erstellen' }).count()).toBe(0);
      const link = german.page.getByRole('link', { name: 'Einwilligung verwalten' });
      expect(await link.getAttribute('href')).toBe('/profile#consent-title');

      const withoutHealth = await newUser();
      const english = await app.open(withoutHealth);
      await english.page.goto(`${app.origin()}/analysis`);
      await english.page.getByText('Health data processing is off', { exact: false }).waitFor();
      expect([...german.errors, ...english.errors]).toEqual([]);
      await german.close();
      await english.close();
    });
  },
);
