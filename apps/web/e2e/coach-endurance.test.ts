// The coach chat's plan and activity cards (#86 phase 3) end to end: the production build and the built API against a
// stand-in for the model provider, which calls the tools. A plan shows with its weeks or days, changed sessions by day
// with what became of them, a logged activity with its pace; they link to the calendar and the activity, and undo.
import { consentVersions } from '@enduva/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { addDays, dayLabel, mondayOf } from '../src/plan/week';
import { provider, providerEnv, script } from './coach-model';
import { stack, strengthApp } from './strength-app';

afterAll(() => void provider.close());
const app = strengthApp(providerEnv);

describe.skipIf(stack === undefined)(
  `coach plan and activity cards (local Supabase${stack ? '' : ': SKIPPED, not running'})`,
  () => {
    it('shows plans, changed sessions and an activity as cards, links to them and undoes them', async () => {
      const user = await app.newUser();
      for (const purpose of ['health_data', 'ai_coach'] as const)
        await app.call(user, 'PUT', `/me/consents/${purpose}`, {
          granted: true,
          consentVersion: consentVersions[purpose],
          source: 'web',
        });
      const today = new Date().toISOString().slice(0, 10);
      const monday = addDays(mondayOf(today), 7);
      const label = (day: string) => dayLabel(day, 'en', { weekday: 'short', day: 'numeric', month: 'short' });

      const { page, errors, close } = await app.open(user);
      await page.goto(`${app.origin()}/coach`);
      await page.getByText('The coach knows your training.', { exact: false }).waitFor();
      const send = async (text: string, tool: string, input: object) => {
        script.push({ tool, input }, { text: 'Done.' });
        await page.getByLabel('Message to the coach').fill(text);
        await page.getByRole('button', { name: 'Send' }).click();
      };

      const week = [
        { day: 'tue', kind: 'endurance', sport: 'run', title: 'Easy run', durationMin: 45, zone: 2 },
        { day: 'sat', kind: 'endurance', sport: 'run', title: 'Long run', durationMin: 90, distanceKm: 15 },
      ];
      await send('Plan 8 weeks', 'create_training_plan', {
        name: 'Spring 10K',
        focus: 'endurance',
        startDate: monday,
        weeks: [{ repeat: 8, sessions: week }],
      });
      const plan = page.getByRole('article').filter({ hasText: 'Training plan: Spring 10K' });
      await plan.getByText('16 sessions').waitFor();
      await plan.getByText('2 sessions · 2 h 15 min').first().waitFor();

      const list = (await app.call(user, 'GET', `/planned-sessions?from=${monday}&to=${addDays(monday, 6)}`)) as {
        items: { id: string; title: string | null }[];
      };
      const sessionId = (title: string) => list.items.find((s) => s.title === title)!.id;
      await send('Move the long run to Sunday and skip the easy one', 'change_planned_sessions', {
        update: [
          { id: sessionId('Long run'), date: addDays(monday, 6) },
          { id: sessionId('Easy run'), status: 'skipped' },
        ],
      });
      const sessions = page.getByRole('article').filter({ hasText: 'Moved from' });
      await sessions.getByText(`Moved from ${label(addDays(monday, 5))}`).waitFor();
      await sessions.getByText('45 min · Z2').waitFor();
      await sessions.getByText('Skipped').waitFor();
      await sessions.getByText('90 min · 15 km').waitFor();

      await send('45 min easy run yesterday, 9 km', 'log_activity', {
        title: 'Easy evening run',
        sport: 'run',
        date: addDays(today, -1),
        durationMin: 45,
        distanceKm: 9,
      });
      const activity = page.getByRole('article').filter({ hasText: 'Easy evening run' });
      await activity.getByText('9.0 km · 45:00 · 5:00 min/km').waitFor();
      await activity.getByRole('button', { name: 'Undo' }).click();
      await activity.getByText('Undone').waitFor();
      expect(await activity.getByRole('link').count()).toBe(0);
      expect((await app.call(user, 'GET', '/activities'))!['items']).toEqual([]);

      await sessions.getByRole('link', { name: 'Open calendar' }).click();
      await page.getByRole('heading', { level: 1, name: 'Training plan' }).waitFor();
      const sunday = dayLabel(addDays(monday, 6), 'en', { weekday: 'long', day: 'numeric', month: 'long' });
      await page.getByRole('listitem', { name: sunday }).getByText('Long run').waitFor();
      expect(errors).toEqual([]);
      await close();
    });
  },
);
