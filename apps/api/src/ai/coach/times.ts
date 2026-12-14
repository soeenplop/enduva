// When a workout or activity the user describes took place (#86, ADR-0011): the fields the model gives, and what is
// assumed without them. Only finished sessions are logged.
import { sql } from 'drizzle-orm';
import * as z from 'zod';

import { type ToolContext, ToolInputError } from './tool.js';

/** Without a start time from the user, a session earlier than today was in the evening. */
const DEFAULT_START = '18:00';

export const startTime = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
  .describe('Local start time, HH:MM; only if the user said it');
export const durationMin = z.number().min(1).max(600).describe('Only if the user said it');
export const rpe = z.int().min(1).max(10).describe('How hard the whole session was, 1–10; only if the user said it');

/** The instants of a local day's start, of `time` on it and of now. */
export async function instants(ctx: ToolContext, day: string, time: string, timeZone: string) {
  const { rows } = await ctx.tx.execute<{ midnight: number; at: number; now: number }>(
    sql`select extract(epoch from ${day}::date::timestamp at time zone ${timeZone})::float8 * 1000 as midnight,
               extract(epoch from (${day}::date + ${time}::time) at time zone ${timeZone})::float8 * 1000 as at,
               extract(epoch from clock_timestamp())::float8 * 1000 as now`,
  );
  return rows[0]!;
}

export const iso = (ms: number) => new Date(ms).toISOString();

/** The start and end of a described session: today it just ended, on another day it was in the evening. */
export async function timesOf(
  ctx: ToolContext,
  input: { date: string; startTime?: string | undefined; durationMin?: number | undefined },
  estimatedMin: number,
): Promise<{ startedAt: string; endedAt: string }> {
  if (input.date > ctx.today) throw new ToolInputError('The date is in the future; only finished sessions are logged');
  const { midnight, at, now } = await instants(ctx, input.date, input.startTime ?? DEFAULT_START, ctx.timeZone);
  const duration = (input.durationMin ?? estimatedMin) * 60_000;
  const start = input.startTime === undefined && input.date === ctx.today ? Math.max(midnight, now - duration) : at;
  if (start > now) throw new ToolInputError('The start is in the future; only finished sessions are logged');
  return { startedAt: iso(start), endedAt: iso(Math.min(now, start + duration)) };
}
