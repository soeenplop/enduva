// Turns an uploaded file into an activity and its stream (task 1.4a). The format comes from the content,
// not the file name or a declared type: a FIT header.
import { createHash } from 'node:crypto';

import { ACTIVITY_IMPORT_MAX_BYTES, type ActivityImportFormat } from '@enduva/contracts';

import { looksLikeFit, parseFit } from './fit.js';
import { ImportError, type ImportedActivity, toActivity } from './parsed.js';

export interface ParseOptions {
  /** IANA time zone the client reported; the activity's `timeZone`. */
  readonly timeZone: string;
}

export interface ParseResult extends ImportedActivity {
  readonly format: ActivityImportFormat;
}

export async function parseActivityFile(bytes: Uint8Array, options: ParseOptions): Promise<ParseResult> {
  if (bytes.byteLength > ACTIVITY_IMPORT_MAX_BYTES) throw new ImportError('too_large');
  const contentHash = createHash('sha256').update(bytes).digest('hex');
  if (!looksLikeFit(bytes)) throw new ImportError('invalid_file');
  const format: ActivityImportFormat = 'fit';
  const file = await parseFit(bytes);
  return { format, ...toActivity(file, { format, timeZone: options.timeZone, contentHash }) };
}
