// The routine list (task 2.4c) end to end: folders, routines by folder, and deleting an empty folder.
import { describe, expect, it } from 'vitest';
import { stack, strengthApp } from './strength-app';

const app = strengthApp();

describe.skipIf(stack === undefined)(`routine list (local Supabase${stack ? '' : ': SKIPPED, not running'})`, () => {
  it('lists routines by folder and manages folders', async () => {
    const user = await app.newUser();
    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/strength`);
    await page.waitForURL('**/strength/routines');
    await page.getByText('No routines yet.', { exact: false }).waitFor();

    await page.getByLabel('New folder').fill('Upper body');
    await page.getByRole('button', { name: 'Add folder' }).click();
    const upper = page.getByRole('region', { name: 'Upper body' });
    await upper.getByText('No routines in this folder.').waitFor();
    await page.getByLabel('New folder').fill('Old plans');
    await page.getByRole('button', { name: 'Add folder' }).click();
    await page.getByRole('region', { name: 'Old plans' }).waitFor();

    // A device adds a routine to the folder and one without a folder.
    const { items } = (await app.call(user, 'GET', '/routine-folders')) as { items: { id: string; name: string }[] };
    const folderId = items.find((f) => f.name === 'Upper body')!.id;
    const exercise = { exerciseId: '00000000-0000-4000-8000-000000000001', sets: [] };
    await app.call(user, 'POST', '/routines', { name: 'Push day', folderId, exercises: [exercise, exercise] }, 201);
    await app.call(user, 'POST', '/routines', { name: 'Mobility', exercises: [] }, 201);
    await page.reload();
    await upper.getByText('Push day').waitFor();
    await upper.getByText('2 exercises').waitFor();
    await page.getByRole('region', { name: 'No folder' }).getByText('Mobility').waitFor();

    // Only an empty folder offers deletion.
    expect(await upper.getByRole('button', { name: 'Delete folder' }).count()).toBe(0);
    await page.getByRole('region', { name: 'Old plans' }).getByRole('button', { name: 'Delete folder' }).click();
    await expect.poll(() => page.getByRole('region', { name: 'Old plans' }).count()).toBe(0);
    expect(errors).toEqual([]);
    await close();
  });
});
