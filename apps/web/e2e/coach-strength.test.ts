// The coach chat's strength cards (#86 phase 2) end to end: the production build and the built API against a stand-in
// for the model provider, which calls the tools. A logged workout and a new routine show as cards with their sets,
// link to the object, and the undo removes it (this also guards the page against crashing on a new message). The user hasn't given the nutrition consent.
import { setTimeout as delay } from 'node:timers/promises';
import { consentVersions } from '@enduva/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { provider, providerEnv, script } from './coach-model';
import { stack, strengthApp } from './strength-app';

afterAll(() => void provider.close());
const app = strengthApp(providerEnv);

describe.skipIf(stack === undefined)(
  `coach strength cards (local Supabase${stack ? '' : ': SKIPPED, not running'})`,
  () => {
    it('shows a logged workout and a routine as cards, links to them and undoes them', async () => {
      const user = await app.newUser();
      for (const purpose of ['health_data', 'ai_coach'] as const)
        await app.call(user, 'PUT', `/me/consents/${purpose}`, {
          granted: true,
          consentVersion: consentVersions[purpose],
          source: 'web',
        });
      // The card names exercises in the profile's language, German by default.
      const list = (await app.call(user, 'GET', '/exercises?q=bench%20press&locale=de')) as {
        items: { id: string; name: string }[];
      };
      const bench = list.items[0]!;
      const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

      const { page, errors, close } = await app.open(user);
      await page.goto(`${app.origin()}/coach`);
      await page.getByText('The coach knows your training.', { exact: false }).waitFor();
      const send = async (text: string) => {
        await page.getByLabel('Message to the coach').fill(text);
        await page.getByRole('button', { name: 'Send' }).click();
      };

      const pending = Promise.withResolvers<void>();
      script.push(
        {
          tool: 'log_workout',
          input: {
            title: 'Evening push',
            date: yesterday,
            durationMin: 45,
            exercises: [{ exerciseId: bench.id, sets: [{ count: 3, reps: 8, weightKg: 80 }] }],
          },
        },
        { text: '**Logged** your workout.', wait: pending.promise },
      );
      await send('Bench press yesterday, 3x8 with 80 kg');
      const workout = page.getByRole('article').filter({ hasText: 'Evening push' });
      try {
        await page.getByText('Logged your workout.', { exact: true }).waitFor();
        // Exercise the production regression: the old web client aborted the response after five seconds.
        await delay(5200);
        expect(await workout.count()).toBe(0);
        expect(await page.getByText('Logged your workout.', { exact: true }).isVisible()).toBe(true);
      } finally {
        pending.resolve();
      }
      await workout.getByText('3 × 8 · 80 kg').waitFor();
      await workout.getByText('45 min · Volume 1,920 kg').waitFor();
      await workout.getByText(bench.name).waitFor();

      script.push(
        {
          tool: 'create_routine',
          input: {
            name: 'Upper body',
            exercises: [
              { exerciseId: bench.id, restS: 120, sets: [{ count: 4, reps: 6, repsMax: 8, weightKg: 82.5 }] },
            ],
          },
        },
        { text: 'Created the routine.' },
      );
      await send('Build me an upper body routine');
      const routine = page.getByRole('article').filter({ hasText: 'Routine: Upper body' });
      await routine.getByText('4 × 6–8 · 82.5 kg').waitFor();
      await routine.getByText('Rest 2:00 min').waitFor();
      await routine.getByRole('button', { name: 'Undo' }).click();
      await routine.getByText('Undone').waitFor();
      expect(await routine.getByRole('link', { name: 'Open' }).count()).toBe(0);
      expect((await app.call(user, 'GET', '/routines'))!['items']).toEqual([]);

      await workout.getByRole('link', { name: 'Open' }).click();
      await page.getByRole('heading', { level: 1, name: 'Evening push' }).waitFor();
      expect(errors).toEqual([]);
      await close();
    });
  },
);
