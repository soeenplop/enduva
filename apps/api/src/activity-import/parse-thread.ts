// Entry of the parse thread (run-parse.ts): parses one file and posts the result or a safe error code.
import { parentPort, workerData } from 'node:worker_threads';

import type { ActivityImportError } from '@enduva/contracts';

import { parseActivityFile, type ParseOptions } from './parse.js';
import { ImportError } from './parsed.js';

const { bytes, options } = workerData as { bytes: Uint8Array; options: ParseOptions };
try {
  parentPort?.postMessage({ ok: true, result: await parseActivityFile(bytes, options) });
} catch (error) {
  // Anything the parsers throw on untrusted bytes is the file's fault; the error itself may quote file content.
  const code: ActivityImportError = error instanceof ImportError ? error.code : 'invalid_file';
  parentPort?.postMessage({ ok: false, code });
}
