// Parsing runs in a worker thread with a deadline: a hostile or pathological file can't block the worker's event loop,
// and is terminated when it takes too long. Its V8 heap is capped too (see PARSE_HEAP_MB), so a runaway document tree
// fails the parse rather than growing the process's heap.
import { Worker } from 'node:worker_threads';

import { ACTIVITY_IMPORT_MAX_BYTES, type ActivityImportError } from '@enduva/contracts';

import type { ParseOptions, ParseResult } from './parse.js';
import { ImportError } from './parsed.js';

/** A 16 MiB file parses in about a second; anything far beyond is refused as `timeout`. */
export const PARSE_TIMEOUT_MS = 30_000;
/**
 * V8 old-generation limit of the parse thread (`resourceLimits.maxOldGenerationSizeMb`): a 16 MiB GPX takes a few
 * hundred megabytes as a document tree. It caps the JavaScript heap only, not the input buffer or the thread's other
 * native allocations, which the 16 MiB input limit bounds. The process as a whole is bounded by the container's memory
 * limit; one parse runs at a time per worker.
 */
export const PARSE_HEAP_MB = 768;

const THREAD = new URL('./parse-thread.js', import.meta.url);

type Message = { ok: true; result: ParseResult } | { ok: false; code: ActivityImportError };

export interface ParseInThreadOptions {
  readonly timeoutMs?: number;
  /** The compiled entry (tests point it at `dist`). */
  readonly thread?: URL;
  /** Sees the thread, for tests that check it has exited. */
  readonly onWorker?: (worker: Worker) => void;
}

/**
 * Parses in a fresh thread and settles only once the thread has exited, so its memory is released before the next
 * parse starts. Rejects with an `ImportError`: `too_large` before any thread starts for an oversized input, the file's
 * own code, `timeout` after `timeoutMs`, and `too_large` when the thread runs out of heap.
 */
export async function parseInThread(
  bytes: Uint8Array,
  options: ParseOptions,
  { timeoutMs = PARSE_TIMEOUT_MS, thread = THREAD, onWorker }: ParseInThreadOptions = {},
): Promise<ParseResult> {
  if (bytes.byteLength > ACTIVITY_IMPORT_MAX_BYTES) throw new ImportError('too_large');
  const worker = new Worker(thread, {
    workerData: { bytes, options },
    resourceLimits: { maxOldGenerationSizeMb: PARSE_HEAP_MB },
    // A parser's console output could quote the file: it is read and dropped, never logged.
    stdout: true,
    stderr: true,
  });
  onWorker?.(worker);
  worker.stdout.resume();
  worker.stderr.resume();
  const exited = new Promise<void>((resolve) => worker.once('exit', () => resolve()));
  let timer: NodeJS.Timeout | undefined;
  const outcome = await new Promise<{ result: ParseResult } | { error: ImportError }>((resolve) => {
    timer = setTimeout(() => resolve({ error: new ImportError('timeout') }), timeoutMs);
    worker.once('message', (message: Message) =>
      resolve(message.ok ? { result: message.result } : { error: new ImportError(message.code) }),
    );
    // The error can quote file content; only its kind is kept.
    worker.once('error', (error: Error & { code?: string }) =>
      resolve({ error: new ImportError(error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'too_large' : 'internal_error') }),
    );
    void exited.then(() => resolve({ error: new ImportError('internal_error') }));
  });
  clearTimeout(timer);
  await worker.terminate();
  await exited;
  if ('error' in outcome) throw outcome.error;
  return outcome.result;
}
