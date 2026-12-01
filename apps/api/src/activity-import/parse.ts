// Turns an uploaded file into an activity and its stream (task 1.4a). The format comes from the content,
// not the file name or a declared type: a FIT header, or the XML root element of GPX or TCX.
import { createHash } from 'node:crypto';

import { ACTIVITY_IMPORT_MAX_BYTES, type ActivityImportFormat } from '@enduva/contracts';

import { looksLikeFit, parseFit } from './fit.js';
import { parseGpx } from './gpx.js';
import { ImportError, type ImportedActivity, toActivity } from './parsed.js';
import { parseTcx } from './tcx.js';
import { localName, parseXml } from './xml.js';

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
  let format: ActivityImportFormat;
  let file;
  if (looksLikeFit(bytes)) {
    format = 'fit';
    file = await parseFit(bytes);
  } else {
    const root = parseXml(bytes);
    const name = localName(root);
    if (name === 'gpx') {
      format = 'gpx';
      file = parseGpx(root);
    } else if (name === 'TrainingCenterDatabase') {
      format = 'tcx';
      file = parseTcx(root);
    } else throw new ImportError('invalid_file');
  }
  return { format, ...toActivity(file, { format, timeZone: options.timeZone, contentHash }) };
}
