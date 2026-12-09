import { ChildProcess } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';

import { waitForApi } from '../e2e/api-readiness.js';

const url = 'http://127.0.0.1:20000';
const token = 'this-run';

afterEach(() => vi.unstubAllGlobals());

it('keeps polling after a successful response from another process', async () => {
  const child = new ChildProcess();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response('healthy'))
    .mockResolvedValueOnce(new Response('healthy', { headers: { 'X-Enduva-E2E-Readiness': token } }));
  vi.stubGlobal('fetch', fetch);

  await waitForApi(child, url, token);

  expect(fetch).toHaveBeenCalledTimes(2);
});

it('reports a child exit while a readiness probe is pending', async () => {
  const child = new ChildProcess();
  vi.stubGlobal(
    'fetch',
    (_url: string, { signal }: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('Probe aborted')), { once: true });
      }),
  );

  const ready = waitForApi(child, url, token);
  child.emit('exit', 1, null);

  await expect(ready).rejects.toThrow('API exited with code 1');
});
