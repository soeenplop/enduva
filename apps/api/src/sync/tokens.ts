import * as z from 'zod';

import { ProblemException } from '../problem/problem.js';

// Opaque tokens of the sync endpoints (ADR-0004): base64url JSON. Clients never parse them; the server validates
// every field, so a forged token can only name another position in the caller's own feed.

const seq = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
const entity = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);

/**
 * Pull position `(change_seq, entity, id)`. Without entity and id it means "after every row of `seq`", which is
 * where a snapshot hands over to the pull.
 */
export interface Cursor {
  readonly seq: number;
  readonly entity?: string;
  readonly id?: string;
}

/** Snapshot position: watermark plus the last `(entity, id)` returned. */
export interface PageToken {
  readonly watermark: number;
  readonly entity: string;
  readonly id: string;
}

const CursorWire = z.union([
  z.strictObject({ v: z.literal(1), s: seq }),
  z.strictObject({ v: z.literal(1), s: seq, e: entity, i: z.uuid() }),
]);
const PageWire = z.strictObject({ v: z.literal(1), w: seq, e: entity, i: z.uuid() });

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

function decode<T>(schema: z.ZodType<T>, token: string): T {
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
  } catch {
    throw new ProblemException('bad_request');
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new ProblemException('bad_request');
  return parsed.data;
}

export const encodeCursor = (cursor: Cursor): string =>
  encode(
    cursor.entity === undefined || cursor.id === undefined
      ? { v: 1, s: cursor.seq }
      : { v: 1, s: cursor.seq, e: cursor.entity, i: cursor.id },
  );

export function decodeCursor(token: string): Cursor {
  const wire = decode(CursorWire, token);
  return 'e' in wire ? { seq: wire.s, entity: wire.e, id: wire.i } : { seq: wire.s };
}

export const encodePage = (page: PageToken): string => encode({ v: 1, w: page.watermark, e: page.entity, i: page.id });

export function decodePage(token: string): PageToken {
  const wire = decode(PageWire, token);
  return { watermark: wire.w, entity: wire.e, id: wire.i };
}
