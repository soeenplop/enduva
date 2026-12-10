// AI routine generation (task 2.11) end to end, against a stand-in for the model provider that answers slowly: the
// page waits for a program that takes longer than an ordinary API call, a save the API takes only in part can be
// completed, and a save whose answer is lost after it committed can be repeated without saving anything twice.
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { consentVersions } from '@enduva/contracts';
import { request } from 'playwright-core';
import { afterAll, describe, expect, it } from 'vitest';
import { stack, strengthApp } from './strength-app';

/** Longer than the 5 s of ordinary API calls from the web server. */
const MODEL_DELAY_MS = 6_000;
const PROGRAM = {
  name: 'Barbell Basics',
  sessions: [
    {
      name: 'Day A',
      exercises: [
        { exercise: 'barbell-squat', sets: 3, reps: 5, repsMax: 8, restS: 150 },
        { exercise: 'barbell-bench-press-medium-grip', sets: 3, reps: 5, repsMax: 8, restS: 150 },
      ],
    },
    {
      name: 'Day B',
      exercises: [
        { exercise: 'barbell-squat', sets: 3, reps: 5, repsMax: 8, restS: 150 },
        { exercise: 'pullups', sets: 3, reps: 5, repsMax: 8, restS: 120 },
      ],
    },
  ],
};

// The OpenAI Responses API as the API's provider SDK reads it.
const provider = createServer((req, res) => {
  req.resume();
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
            content: [{ type: 'output_text', text: JSON.stringify(PROGRAM), annotations: [] }],
          },
        ],
        usage: { input_tokens: 100, output_tokens: 50 },
      }),
    );
  }, MODEL_DELAY_MS);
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

describe.skipIf(stack === undefined)(`AI generation (local Supabase${stack ? '' : ': SKIPPED, not running'})`, () => {
  it('recovers a folder collision and saves a slow program once despite a rejected day and lost answer', async () => {
    const user = await app.newUser();
    for (const purpose of ['health_data', 'ai_coach'] as const)
      await app.call(user, 'PUT', `/me/consents/${purpose}`, {
        granted: true,
        consentVersion: consentVersions[purpose],
        source: 'web',
      });
    const { page, errors, close } = await app.open(user);
    await page.goto(`${app.origin()}/strength/routines/generate`);
    await page.getByLabel('Training days per week').selectOption('2');
    await page.getByRole('button', { name: 'Generate', exact: true }).click();
    await page.getByRole('heading', { level: 2, name: 'Barbell Basics' }).waitFor({ timeout: 30_000 });

    const save = page.getByRole('button', { name: 'Save in new folder “Barbell Basics”' });
    // Collide with the first folder id and with day B when the browser retries the folder.
    let takenFolderId: string | undefined;
    let attempts = 0;
    await page.route('**/_serverFn/**', async (route) => {
      const req = route.request();
      if (req.method() !== 'POST') return route.continue();
      const ids = (req.postData() ?? '').match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? [];
      attempts++;
      if (attempts === 1) {
        takenFolderId = ids[1]!;
        await app.call(user, 'POST', '/sync/push', {
          mutations: [
            {
              mutationId: randomUUID(),
              entity: 'routine_folder',
              entityId: takenFolderId,
              op: 'upsert',
              payload: { name: 'Existing plans', sortOrder: 0 },
            },
          ],
        });
      }
      if (attempts === 2) {
        expect(await app.call(user, 'GET', '/routines')).toMatchObject({ items: [] });
        const payload = { name: 'Taken', folderId: null, notes: null, sortOrder: 9, exercises: [] };
        await app.call(user, 'POST', '/sync/push', {
          mutations: [{ mutationId: randomUUID(), entity: 'routine', entityId: ids[5], op: 'upsert', payload }],
        });
      }
      await route.continue();
    });
    await save.click();
    await page.getByText("Part of the program couldn't be saved.", { exact: false }).waitFor();
    await page.unroute('**/_serverFn/**');
    expect(attempts).toBe(2);

    // The next save commits the rest, but its answer is lost on the way back.
    const upstream = await request.newContext();
    await page.route('**/_serverFn/**', async (route) => {
      const req = route.request();
      if (req.method() !== 'POST') return route.continue();
      await upstream.fetch(req.url(), {
        method: 'POST',
        headers: await req.allHeaders(),
        data: req.postDataBuffer() ?? undefined,
        maxRedirects: 0,
      });
      await route.abort();
    });
    await save.click();
    await page.getByText("Couldn't save the program.", { exact: false }).waitFor();
    await page.unroute('**/_serverFn/**');
    await upstream.dispose();
    await save.click();
    await page.waitForURL(`${app.origin()}/strength/routines`);

    const folders = (await app.call(user, 'GET', '/routine-folders')) as { items: { id: string; name: string }[] };
    expect(folders.items.map((folder) => folder.name).sort()).toEqual(['Barbell Basics', 'Existing plans']);
    const generated = folders.items.find((folder) => folder.name === 'Barbell Basics')!;
    expect(generated.id).not.toBe(takenFolderId);
    const routines = (await app.call(user, 'GET', '/routines')) as {
      items: { name: string; folderId: string | null }[];
    };
    expect(
      routines.items.filter((routine) => routine.name !== 'Taken').map((routine) => [routine.name, routine.folderId]),
    ).toEqual([
      ['Day A', generated.id],
      ['Day B', generated.id],
    ]);
    expect(routines.items).toHaveLength(3);
    expect(errors).toEqual([]);
    await close();
  }, 90_000);
});
