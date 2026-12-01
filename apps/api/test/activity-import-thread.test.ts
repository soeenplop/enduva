import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { ACTIVITY_IMPORT_MAX_BYTES } from '@enduva/contracts';
import { describe, expect, it } from 'vitest';

import { ImportError } from '../src/activity-import/parsed.js';
import { parseInThread } from '../src/activity-import/run-parse.js';

// The thread runs the compiled entry, as in the container. Turbo builds the package before its tests.
const thread = new URL('../dist/activity-import/parse-thread.js', import.meta.url);
if (!existsSync(fileURLToPath(thread)))
  throw new Error('dist/activity-import/parse-thread.js is missing: run `pnpm build`');

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`fixtures/activity-import/${name}`, import.meta.url)));
const options = { timeZone: 'UTC' };

describe('parseInThread', () => {
  it('parses in a worker thread', async () => {
    const result = await parseInThread(fixture('coros-pace-trail-run.fit'), options, { thread });
    expect(result.format).toBe('fit');
    expect(result.data.sport).toBe('run');
    expect(result.stream.time.at(-1)).toBe(900);
  });

  it("passes on the file's error code", async () => {
    const error = await parseInThread(new TextEncoder().encode('<!DOCTYPE x><gpx/>'), options, { thread }).catch(
      (e: unknown) => e,
    );
    expect(error).toEqual(new ImportError('invalid_file'));
    expect((error as ImportError).code).toBe('invalid_file');
  });

  it('terminates a parse that takes too long, and settles only after the thread has exited', async () => {
    let exited = false;
    const error = await parseInThread(fixture('run.tcx'), options, {
      thread,
      timeoutMs: 1,
      onWorker: (worker) => worker.once('exit', () => (exited = true)),
    }).catch((e: unknown) => e);
    expect((error as ImportError).code).toBe('timeout');
    expect(exited).toBe(true);
  });

  it('settles after the thread has exited when it succeeds too', async () => {
    let exited = false;
    await parseInThread(fixture('run.tcx'), options, {
      thread,
      onWorker: (worker) => worker.once('exit', () => (exited = true)),
    });
    expect(exited).toBe(true);
  });

  it('refuses an oversized input without starting a thread', async () => {
    let started = false;
    const error = await parseInThread(new Uint8Array(ACTIVITY_IMPORT_MAX_BYTES + 1), options, {
      thread,
      onWorker: () => (started = true),
    }).catch((e: unknown) => e);
    expect((error as ImportError).code).toBe('too_large');
    expect(started).toBe(false);
  });
});
