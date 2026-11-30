// Parsing runs in a worker thread with its own heap limit and a deadline: a hostile or pathological file can't block
// the worker's event loop or exhaust its memory, and is terminated when it takes too long.
import { Worker } from 'node:worker_threads';

import type { ActivityImportError } from '@enduva/contracts';

import type { ParseOptions, ParseResult } from './parse.js';
import { ImportError } from './parsed.js';

/** A 16 MiB file parses in about a second; anything far beyond is refused as `timeout`. */
export const PARSE_TIMEOUT_MS = 30_000;
/** Heap of the parse thread: a 16 MiB GPX takes a few hundred megabytes as a document tree. */
export const PARSE_HEAP_MB = 768;

const THREAD = new URL('./parse-thread.js', import.meta.url);

type Message = { ok: true; result: ParseResult } | { ok: false; code: ActivityImportError };

/**
 * Parses in a fresh thread. Rejects with an `ImportError`: the file's own code, `timeout` after `timeoutMs`, and
 * `too_large` when the thread runs out of memory. `thread` is the compiled entry (tests point it at `dist`).
 */
export function parseInThread(
  bytes: Uint8Array,
  options: ParseOptions,
  { timeoutMs = PARSE_TIMEOUT_MS, thread = THREAD }: { timeoutMs?: number; thread?: URL } = {},
): Promise<ParseResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const worker = new Worker(thread, {
      workerData: { bytes, options },
      resourceLimits: { maxOldGenerationSizeMb: PARSE_HEAP_MB },
      // A parser's console output could quote the file: it is read and dropped, never logged.
      stdout: true,
      stderr: true,
    });
    worker.stdout.resume();
    worker.stderr.resume();
    const settle = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      outcome();
      void worker.terminate();
    };
    const timer = setTimeout(() => settle(() => reject(new ImportError('timeout'))), timeoutMs);
    worker.once('message', (message: Message) =>
      settle(() => (message.ok ? resolve(message.result) : reject(new ImportError(message.code)))),
    );
    // The error can quote file content; only its kind is kept.
    worker.once('error', (error: Error & { code?: string }) =>
      settle(() => reject(new ImportError(error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'too_large' : 'internal_error'))),
    );
    worker.once('exit', () => settle(() => reject(new ImportError('internal_error'))));
  });
}
