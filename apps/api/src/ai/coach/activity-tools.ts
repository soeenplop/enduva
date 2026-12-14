// The coach's activity writes (#86 phase 3, ADR-0011): log an endurance activity the user describes, correct and delete
// one. What a device or file recorded keeps its measurements, as in the app: only title, sport and RPE can be changed.
// One entered by hand (source `manual`) has no recording behind it, so its time and distance can be corrected too.
// Streams, routes, laps and notes are never touched. They need no consent besides the chat's own.
import { type ActivityData, ActivitySport } from '@enduva/contracts';
import { sql } from 'drizzle-orm';
import * as z from 'zod';

import { activityEntity, analysedActivityEntity } from '../../activities/activity-entity.js';
import { type SyncRow, toRecord } from '../../sync/entity.js';
import { changeSummary } from './cards.js';
import { changedRow } from './changes.js';
import { activityCard } from './endurance-cards.js';
import { date, id } from './results.js';
import { instants, iso, rpe, startTime, timesOf } from './times.js';
import { type CoachTool, defineTool, type ToolContext, ToolInputError } from './tool.js';
import { createRow, deleteRow, lockRow, replaceRow, settle } from './writes.js';

const title = z.string().trim().min(1).max(200);
const durationMin = z.number().min(1).max(2880);
const measures = {
  distanceKm: z.number().positive().max(1000).nullable().optional(),
  elevationGainM: z.number().min(0).max(20_000).nullable().optional(),
  avgHeartRate: z.number().min(30).max(250).nullable().optional(),
};

const metres = (km: number | null | undefined) => (km == null ? null : Math.round(km * 1000));

/** The effects of a changed or deleted activity (`settle`). */
const settled = (ctx: ToolContext, row: SyncRow, before: SyncRow) =>
  settle(ctx, 'activity', [changedRow('activity', row, before)], async () => activityEntity.afterApply?.(ctx.tx, row));

const logActivity = defineTool({
  name: 'log_activity',
  description:
    'Logs a finished endurance activity the user describes, e.g. “45 min easy run yesterday, 8 km”. First check with list_activities that it isn’t there already from a device. Without a start time it is estimated (`assumed` in the result).',
  input: z.object({
    title: title.describe('Short, in the user’s language, e.g. “Lockerer Lauf”'),
    sport: ActivitySport,
    date: date.describe('The day of the activity, YYYY-MM-DD; today or earlier'),
    startTime: startTime.optional(),
    durationMin: durationMin.describe('Ask for it if the user didn’t say it'),
    ...measures,
    rpe: rpe.optional(),
  }),
  run: async (ctx, input) => {
    const { startedAt } = await timesOf(ctx, input, input.durationMin);
    const data: ActivityData = {
      sport: input.sport,
      subType: null,
      startedAt,
      timeZone: ctx.timeZone,
      durationS: Math.round(input.durationMin * 60),
      movingTimeS: null,
      distanceM: metres(input.distanceKm),
      elevationGainM: input.elevationGainM ?? null,
      avgHeartRate: input.avgHeartRate ?? null,
      maxHeartRate: null,
      avgSpeedMps: null,
      maxSpeedMps: null,
      avgCadence: null,
      energyKcal: null,
      rpe: input.rpe ?? null,
      title: input.title,
      description: null,
      privateNotes: null,
      source: 'manual',
      externalId: null,
      device: null,
      laps: [],
    };
    const row = await createRow(ctx, activityEntity, data);
    const rows = await settle(ctx, 'activity', [changedRow('activity', row)], async () =>
      analysedActivityEntity(ctx.quota).afterApply?.(ctx.tx, row),
    );
    const card = await activityCard(ctx.tx, 'created', row.id);
    ctx.change({ card, rows });
    return { ...changeSummary(card), assumed: input.startTime === undefined ? ['startTime'] : [] };
  },
});

const updateActivity = defineTool({
  name: 'update_activity',
  description:
    'Corrects an endurance activity: title, sport or RPE. For one that was entered by hand or logged here also its day, start time, duration, distance, elevation gain and average heart rate; a recorded one keeps what the device measured.',
  input: z.object({
    id,
    title: title.optional(),
    sport: ActivitySport.optional(),
    rpe: rpe.nullable().optional(),
    date: date.optional(),
    startTime: startTime.optional(),
    durationMin: durationMin.optional(),
    ...measures,
  }),
  run: async (ctx, input) => {
    const before = await lockRow(ctx, activityEntity, input.id);
    const data = toRecord(activityEntity, before).data as ActivityData;
    const { id: _id, title: _title, sport: _sport, rpe: _rpe, ...measured } = input;
    if (Object.values(measured).some((v) => v !== undefined) && data.source !== 'manual')
      throw new ToolInputError('A device or file recorded this activity: only its title, sport and RPE can be changed');
    const next: ActivityData = {
      ...data,
      title: input.title ?? data.title,
      sport: input.sport ?? data.sport,
      rpe: input.rpe === undefined ? data.rpe : input.rpe,
      startedAt: await startOf(ctx, data, input),
      ...(input.durationMin === undefined
        ? {}
        : { durationS: Math.round(input.durationMin * 60), movingTimeS: null, avgSpeedMps: null }),
      ...(input.distanceKm === undefined ? {} : { distanceM: metres(input.distanceKm), avgSpeedMps: null }),
      ...(input.elevationGainM === undefined ? {} : { elevationGainM: input.elevationGainM }),
      ...(input.avgHeartRate === undefined ? {} : { avgHeartRate: input.avgHeartRate }),
    };
    if (JSON.stringify(next) === JSON.stringify(data)) throw new ToolInputError('Nothing to change');
    const row = await replaceRow(ctx, activityEntity, input.id, next);
    const rows = await settled(ctx, row, before);
    const card = await activityCard(ctx.tx, 'updated', input.id);
    ctx.change({ card, rows });
    return changeSummary(card);
  },
});

/** The start after a correction of the day or time. */
async function startOf(
  ctx: ToolContext,
  data: ActivityData,
  input: { readonly date?: string | undefined; readonly startTime?: string | undefined },
): Promise<string> {
  if (input.date === undefined && input.startTime === undefined) return data.startedAt;
  const { rows } = await ctx.tx.execute<{ date: string; time: string }>(
    sql`select local::date::text as date, to_char(local, 'HH24:MI') as time
        from (select ${data.startedAt}::timestamptz at time zone ${data.timeZone} as local) l`,
  );
  const { at, now } = await instants(ctx, input.date ?? rows[0]!.date, input.startTime ?? rows[0]!.time, data.timeZone);
  if (at > now) throw new ToolInputError('The start is in the future');
  return iso(at);
}

const deleteActivity = defineTool({
  name: 'delete_activity',
  description:
    'Deletes an endurance activity, also one from a device or file; a share link to it stops working. Only when the user asks for it.',
  input: z.object({ id }),
  run: async (ctx, input) => {
    const before = await lockRow(ctx, activityEntity, input.id);
    const card = await activityCard(ctx.tx, 'deleted', input.id);
    const row = await deleteRow(ctx, activityEntity, input.id);
    ctx.change({ card, rows: await settled(ctx, row, before) });
    return changeSummary(card);
  },
});

export const ACTIVITY_TOOLS: readonly CoachTool[] = [logActivity, updateActivity, deleteActivity];
