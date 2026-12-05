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
  /** Issued while live health data was hidden (no `health_data` consent): expires once it is visible again. */
  readonly hidden?: boolean;
}

/** Snapshot position: watermark plus the last `(entity, id)` returned. */
export interface PageToken {
  readonly watermark: number;
  readonly entity: string;
  readonly id: string;
  /** The snapshot started while live health data was hidden: its later pages hide it too. */
  readonly hidden?: boolean;
}

const hidden = z.literal(1).optional();
const CursorWire = z.union([
  z.strictObject({ v: z.literal(1), s: seq, h: hidden }),
  z.strictObject({ v: z.literal(1), s: seq, e: entity, i: z.uuid(), h: hidden }),
]);
const PageWire = z.strictObject({ v: z.literal(1), w: seq, e: entity, i: z.uuid(), h: hidden });
const flag = (value: boolean | undefined) => (value === true ? { h: 1 } : {});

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
      ? { v: 1, s: cursor.seq, ...flag(cursor.hidden) }
      : { v: 1, s: cursor.seq, e: cursor.entity, i: cursor.id, ...flag(cursor.hidden) },
  );

export function decodeCursor(token: string): Cursor {
  const wire = decode(CursorWire, token);
  const base = 'e' in wire ? { seq: wire.s, entity: wire.e, id: wire.i } : { seq: wire.s };
  return wire.h === undefined ? base : { ...base, hidden: true };
}

export const encodePage = (page: PageToken): string =>
  encode({ v: 1, w: page.watermark, e: page.entity, i: page.id, ...flag(page.hidden) });

export function decodePage(token: string): PageToken {
  const wire = decode(PageWire, token);
  const base = { watermark: wire.w, entity: wire.e, id: wire.i };
  return wire.h === undefined ? base : { ...base, hidden: true };
}
