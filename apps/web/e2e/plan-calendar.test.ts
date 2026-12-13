// The plan calendar (task 4.3) end to end: the empty state, a week of planned sessions, moving one to another day,
// skipping one and undoing the skip, and paging between weeks. The plan is made over the API (generation is 4.2).
import { describe, expect, it } from 'vitest';
import { stack, strengthApp, type User } from './strength-app';

const app = strengthApp();

const MONDAY = '2030-01-07';
const NO_TARGETS = { durationS: null, distanceM: null, zone: null, workout: null };

const sessions = async (user: User) =>
  (
    (await app.call(user, 'GET', `/planned-sessions?from=${MONDAY}&to=2030-01-13`)) as {
      items: { title: string | null; kind: string; date: string; status: string; originalDate: string | null }[];
    }
  ).items;

describe.skipIf(stack === undefined)(`plan calendar (local Supabase${stack ? '' : ': SKIPPED, not running'})`, () => {
  it('moves and skips planned sessions', async () => {
    const user = await app.newUser();
    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/plan?week=${MONDAY}`);
    await page.getByRole('heading', { name: 'Training plan', level: 1 }).waitFor();
    await page.getByText('No training plan yet').waitFor();

    await app.call(
      user,
      'POST',
      '/plans',
      {
        name: 'Base block',
        goal: null,
        focus: 'hybrid',
        startDate: MONDAY,
        endDate: '2030-02-03',
        sessions: [
          {
            date: MONDAY,
            kind: 'endurance',
            sport: 'run',
            title: null,
            targets: { ...NO_TARGETS, durationS: 2700, distanceM: 10_000 },
          },
          { date: '2030-01-09', kind: 'strength', sport: null, title: 'Full body' },
          { date: '2030-01-11', kind: 'rest', sport: null },
        ],
      },
      201,
    );
    await page.reload();
    const day = (name: string) => page.getByRole('listitem', { name, exact: true });
    const monday = day('Monday, January 7');
    const run = monday.getByRole('listitem', { name: 'Run' });
    await run.getByText('45 min · 10 km').waitFor();
    await day('Friday, January 11').getByRole('listitem', { name: 'Rest day' }).waitFor();
    expect(await day('Sunday, January 13').getByText('Nothing planned').isVisible()).toBe(true);

    // Move the run to Tuesday: it leaves Monday and shows where it came from.
    await expect.poll(() => run.getByRole('button', { name: 'Move' }).isDisabled()).toBe(true);
    await run.getByLabel('Move to').fill('2030-01-08');
    await run.getByRole('button', { name: 'Move' }).click();
    const moved = day('Tuesday, January 8').getByRole('listitem', { name: 'Run' });
    await moved.getByText('Moved from Jan 7').waitFor();
    await monday.getByText('Nothing planned').waitFor();
    expect((await sessions(user)).find((s) => s.kind === 'endurance')).toMatchObject({
      date: '2030-01-08',
      status: 'moved',
      originalDate: MONDAY,
    });

    // Skip the strength session, then plan it again.
    const strength = day('Wednesday, January 9').getByRole('listitem', { name: 'Full body' });
    await strength.getByRole('button', { name: 'Skip', exact: true }).click();
    await strength.getByText('Skipped', { exact: true }).waitFor();
    expect(await strength.getByRole('button', { name: 'Move' }).count()).toBe(0);
    expect((await sessions(user)).find((s) => s.title === 'Full body')?.status).toBe('skipped');
    await strength.getByRole('button', { name: 'Undo skip' }).click();
    await strength.getByRole('button', { name: 'Skip', exact: true }).waitFor();
    expect((await sessions(user)).find((s) => s.title === 'Full body')?.status).toBe('planned');

    // Moving it back to its first day makes it a planned session again.
    await moved.getByLabel('Move to').fill(MONDAY);
    await moved.getByRole('button', { name: 'Move' }).click();
    await monday.getByRole('listitem', { name: 'Run' }).waitFor();
    expect(await monday.getByText('Moved from', { exact: false }).count()).toBe(0);

    // Paging: the next week is empty, the previous one is back.
    await page.getByRole('link', { name: 'Next week' }).click();
    await page.waitForURL(/week=2030-01-14/);
    await day('Monday, January 14').getByText('Nothing planned').waitFor();
    await page.getByRole('link', { name: 'Previous week' }).click();
    await monday.getByRole('listitem', { name: 'Run' }).waitFor();
    expect(errors).toEqual([]);
    await close();
  });

  it('speaks German', async () => {
    const user = await app.newUser();
    const { page, errors, close } = await app.open(user, 'de-DE');
    await page.goto(`${app.origin()}/plan?week=${MONDAY}`);
    await page.getByRole('heading', { name: 'Trainingsplan', level: 1 }).waitFor();
    await page.getByText('Noch kein Trainingsplan').waitFor();
    expect(errors).toEqual([]);
    await close();
  });
});
