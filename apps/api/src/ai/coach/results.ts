// What a read tool of the coach returns to the model (#622, #629): bounded, so one large day or plan can't inflate the
// next provider request, and with days as `YYYY-MM-DD`.
import * as z from 'zod';

import { ToolInputError } from './tool.js';

/** Cap on the JSON of one list, in characters, whatever its length: about 3k tokens. */
export const RESULT_MAX_CHARS = 12_000;

export interface Bounded<T> {
  readonly items: T[];
  /** Items were left out. */
  readonly truncated: boolean;
}

/** The first items, at most `max` and within `RESULT_MAX_CHARS`; never none if there is one. */
export function bounded<T>(all: readonly T[], max: number): Bounded<T> {
  const items: T[] = [];
  let size = 0;
  for (const item of all.slice(0, max)) {
    size += JSON.stringify(item).length;
    if (size > RESULT_MAX_CHARS && items.length > 0) break;
    items.push(item);
  }
  return { items, truncated: items.length < all.length };
}

/** `value` without its null fields, at any depth: for nested targets and sets, whose fields are mostly unset. */
export const withoutNulls = <T>(value: T): T =>
  JSON.parse(JSON.stringify(value, (_key, field: unknown) => (field === null ? undefined : field))) as T;

export const id = z.uuid();
export const date = z.iso.date().describe('A day, YYYY-MM-DD, in the user’s time zone');

const DAY_MS = 86_400_000;

export const addDays = (day: string, days: number) =>
  new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);

/** The days from `from` to `to`, both inclusive; an input error if there are none or more than `max`. */
export function daysBetween(from: string, to: string, max: number): number {
  const days = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
  if (days < 1) throw new ToolInputError('`from` must not be after `to`');
  if (days > max) throw new ToolInputError(`At most ${max} days at a time`);
  return days;
}
