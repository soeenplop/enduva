// The coach's endurance tools (#629, ADR-0011): the user's activities. Read only; they need no consent besides the
// chat's own, but a session's energy is active energy, so it needs `ai_nutrition`. The title is sent, so the user recognises the activity; never its notes, route, places, start time,
// device or source (docs/privacy/ai-data-flows.md).
import { ActivitySport } from '@enduva/contracts';
import { HUNDRED_METRES_M, KILOMETRE_M, speedMps, speedToPace } from '@enduva/domain';
import { sql } from 'drizzle-orm';
import * as z from 'zod';

import { comparableSessions } from '../context/history.js';
import { round } from '../context/round.js';
import {
  SESSION_COLUMNS,
  SESSION_JOINS,
  SESSION_MAX_ENTRIES,
  SESSION_SUB_TYPES,
  sessionContext,
  type SessionLap,
  type StoredSession,
  streamFacts,
  swimSets,
} from '../context/session.js';
import { bounded, date, id } from './results.js';
import { type CoachTool, defineTool, ToolInputError } from './tool.js';

export const ACTIVITY_RESULTS = 30;

type N = number | null;

/** The speed as athletes read it: a pace per km or 100 m, or km/h for a ride. Models get the conversion wrong. */
function speed(sport: string, mps: N): { pace: string | null } | { speedKmh: N } {
  if (sport === 'ride') return { speedKmh: round(mps === null ? null : mps * 3.6, 1) };
  if (sport === 'other') return { pace: null };
  const swim = sport === 'swim_pool' || sport === 'swim_open_water';
  const paceS = mps === null ? null : speedToPace(mps, swim ? HUNDRED_METRES_M : KILOMETRE_M);
  if (paceS === null) return { pace: null };
  const total = Math.round(paceS);
  return { pace: `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')} min/${swim ? '100 m' : 'km'}` };
}

const listActivities = defineTool({
  name: 'list_activities',
  description:
    'The user’s endurance activities (runs, rides, hikes, swims), newest first: id, date, title, distance in metres, duration in seconds, pace or speed, heart rate in bpm, load on the TSS scale. For the latest activity, leave out the dates. Give the id to get_activity.',
  input: z.object({
    from: date.optional(),
    to: date.optional(),
    sport: ActivitySport.optional(),
  }),
  run: async (ctx, input) => {
    const day = sql`app.local_date(a.started_at, a.time_zone)`;
    const { rows } = await ctx.tx.execute<{
      id: string;
      date: string;
      title: string | null;
      sport: string;
      sub_type: string | null;
      duration_s: number;
      moving_time_s: N;
      distance_m: N;
      elevation_gain_m: N;
      avg_heart_rate: N;
      avg_speed_mps: N;
      energy_kcal: N;
      rpe: N;
      load: N;
    }>(
      sql`select a.id, ${day}::text as date, a.title, a.sport, a.sub_type, a.duration_s, a.moving_time_s, a.distance_m,
                 a.elevation_gain_m, a.avg_heart_rate, a.avg_speed_mps, a.energy_kcal, a.rpe,
                 l.load_value::float8 as load
          from app.activities a left join app.activity_load l on l.activity_id = a.id
          where a.user_id = app.current_user_id() and a.deleted_at is null
            ${input.sport === undefined ? sql`` : sql`and a.sport = ${input.sport}`}
            ${input.from === undefined ? sql`` : sql`and ${day} >= ${input.from}::date`}
            ${input.to === undefined ? sql`` : sql`and ${day} <= ${input.to}::date`}
          order by a.started_at desc, a.id desc limit ${ACTIVITY_RESULTS + 1}`,
    );
    const { items, truncated } = bounded(
      rows.map((row) => ({
        id: row.id,
        date: row.date,
        title: row.title,
        sport: row.sport,
        subType: row.sub_type !== null && SESSION_SUB_TYPES.has(row.sub_type) ? row.sub_type : null,
        durationS: round(row.duration_s, 0),
        movingTimeS: round(row.moving_time_s, 0),
        distanceM: round(row.distance_m, 0),
        ...speed(
          row.sport,
          row.avg_speed_mps ??
            (row.distance_m === null ? null : speedMps(row.distance_m, row.moving_time_s ?? row.duration_s)),
        ),
        elevationGainM: round(row.elevation_gain_m, 0),
        avgHeartRate: round(row.avg_heart_rate, 0),
        ...(ctx.nutrition ? { energyKcal: round(row.energy_kcal, 0) } : {}),
        rpe: row.rpe,
        load: round(row.load, 1),
      })),
      ACTIVITY_RESULTS,
    );
    return { activities: items, truncated };
  },
});

const getActivity = defineTool({
  name: 'get_activity',
  description:
    'One activity in detail: totals, device laps, kilometre splits and swim sets (separate views of the same session, never add them up), time share per heart-rate zone 1–5 in percent, drift between the halves (decouplingPercent > 5: heart rate rose relative to speed), best times in seconds by distance, load, and comparable earlier sessions (same sport, within 20 % of the distance; daysAgo counts back from this activity). Seconds, metres, m/s, bpm, kcal.',
  input: z.object({ id }),
  run: async (ctx, input) => {
    const { rows } = await ctx.tx.execute<
      StoredSession & { title: string | null; local_date: string; started_at: string }
    >(
      sql`select a.title, app.local_date(a.started_at, a.time_zone)::text as local_date,
                 to_jsonb(a.started_at) #>> '{}' as started_at, ${SESSION_COLUMNS}
          from app.activities a ${SESSION_JOINS} where a.id = ${input.id} and a.deleted_at is null`,
    );
    const row = rows[0];
    if (row === undefined) throw new ToolInputError('No such activity');
    const facts = await streamFacts(ctx.tx, ctx.storage, {
      id: input.id,
      localDate: row.local_date,
      maxHeartRate: row.max_heart_rate,
    });
    const { avgSpeedMps, deviceLaps, kmSplits, energyKcal, ...session } = sessionContext(row, facts);
    const laps = (list: readonly SessionLap[]) =>
      list.map(({ avgSpeedMps: mps, ...lap }) => ({ ...lap, ...speed(row.sport, mps) }));
    const kinds = (kind: string) => row.laps.filter((l) => l.kind === kind).length;
    const comparable =
      row.distance_m === null
        ? undefined
        : await comparableSessions(ctx.tx, { before: row.started_at, sport: row.sport, distanceM: row.distance_m });
    return {
      id: input.id,
      date: row.local_date,
      title: row.title,
      ...session,
      ...(ctx.nutrition ? { energyKcal } : {}),
      ...speed(row.sport, avgSpeedMps),
      ...(deviceLaps === undefined ? {} : { deviceLaps: laps(deviceLaps) }),
      ...(kmSplits === undefined ? {} : { kmSplits: laps(kmSplits) }),
      ...(comparable === undefined
        ? {}
        : {
            comparableSessions: comparable.map(({ avgSpeedMps: mps, ...c }) => ({ ...c, ...speed(row.sport, mps) })),
          }),
      truncated:
        Math.max(
          kinds('device_lap'),
          kinds('auto_km') || (kmSplits === undefined ? 0 : (row.splits?.length ?? 0)),
          swimSets(row.laps).length,
        ) > SESSION_MAX_ENTRIES,
    };
  },
});

export const ENDURANCE_TOOLS: readonly CoachTool[] = [listActivities, getActivity];
