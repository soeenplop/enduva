import { describe, expect, it } from 'vitest';

import { ProblemException } from '../src/problem/problem.js';
import { decodeCursor, decodePage, encodeCursor, encodePage } from '../src/sync/tokens.js';

const id = '0190f5a0-0000-7000-8000-000000000001';
const token = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('sync tokens', () => {
  it('round-trip cursors and snapshot pages', () => {
    expect(decodeCursor(encodeCursor({ seq: 7 }))).toEqual({ seq: 7 });
    expect(decodeCursor(encodeCursor({ seq: 7, entity: 'note', id }))).toEqual({ seq: 7, entity: 'note', id });
    expect(decodePage(encodePage({ watermark: 3, entity: 'note', id }))).toEqual({ watermark: 3, entity: 'note', id });
  });

  it.each([
    'not base64 json',
    token({ v: 2, s: 1 }),
    token({ v: 1, s: -1 }),
    token({ v: 1, s: 1.5 }),
    token({ v: 1, s: 1, e: 'note' }),
    token({ v: 1, s: 1, e: 'Note', i: id }),
    token({ v: 1, s: 1, e: 'note', i: 'x' }),
    token({ v: 1, s: 1, extra: true }),
  ])('refuses the cursor %s with bad_request', (value) => {
    expect(() => decodeCursor(value)).toThrow(ProblemException);
  });

  it('refuses a cursor as a page token', () => {
    expect(() => decodePage(encodeCursor({ seq: 1, entity: 'note', id }))).toThrow(ProblemException);
  });
});
