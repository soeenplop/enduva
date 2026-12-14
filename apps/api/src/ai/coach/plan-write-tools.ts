// The coach's training-plan writes (#86 phase 3, ADR-0011): create a plan with its sessions, change or delete one, and
// change the sessions of a plan. They use the endpoints' writes (plans/write.ts); a new plan must pass the rules a
// generated one does. Notes the user wrote are never read or changed. They need no consent besides the chat's own.
import {
  ActivitySport,
  type CoachPlanSession,
  type PlannedSession,
  PlannedSessionData,
  type PlannedSessionData as SessionData,
  PlanFocus,
  PlanStatus,
  PlannedSessionKind,
} from '@enduva/contracts';
import {
  PLAN_MAX_SESSION_S,
  PLAN_MAX_SESSIONS_PER_DAY,
  PLAN_MAX_WEEKLY_INCREASE,
  PLAN_MIN_REST_DAYS_PER_WEEK,
  PLAN_WEEKLY_INCREASE_ALLOWANCE_S,
  type PlanViolation,
  planViolations,
} from '@enduva/domain';
import { sql } from 'drizzle-orm';
import * as z from 'zod';

import { type CompletionRef, reopenOrphanedSessions } from '../../plans/completion.js';
import { readPlans, readSession, readSessions } from '../../plans/read.js';
import {
  addSessions,
  deletePlan,
  deleteSession,
  insertPlan,
  linkSession,
  lockPlan,
  unlinkSession,
  updatePlan,
  updateSession,
} from '../../plans/write.js';
import { ProblemException } from '../../problem/problem.js';
import { coachChatPromptRef } from '../prompts/coach-chat.js';
import { restSessions } from '../training/plan-generation.js';
import { changeSummary } from './cards.js';
import { cardSession, planCard, sessionsCard } from './endurance-cards.js';
import { type PlanState, planRow, planState } from './plan-changes.js';
import { addDays, date, id } from './results.js';
import { type CoachTool, defineTool, type ToolContext, ToolInputError } from './tool.js';

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const MAX_WEEKS = 52;
const MAX_CHANGES = 40;

const name = z.string().trim().min(1).max(200);
const goal = z.string().trim().min(1).max(2000);
const title = z.string().trim().min(1).max(200).describe('Short, in the user’s language, e.g. “Langer Lauf”');
const durationMin = z.number().positive().max(1440);
const targets = {
  distanceKm: z.number().positive().max(1000).nullable().optional(),
  zone: z.int().min(1).max(5).nullable().optional().describe('Heart-rate zone 1–5, endurance only'),
};
const sport = ActivitySport.optional().describe('For endurance, required');
const routineId = id.optional().describe('For strength: the routine from list_routines to do');
const notes = z
  .string()
  .trim()
  .min(1)
  .max(1000)
  .optional()
  .describe('How to do it, one short sentence, e.g. the intervals; only where the title isn’t enough');

interface SessionInput {
  readonly kind: SessionData['kind'];
  readonly sport?: ActivitySport | undefined;
  readonly title?: string | undefined;
  readonly durationMin?: number | null | undefined;
  readonly distanceKm?: number | null | undefined;
  readonly zone?: number | null | undefined;
  readonly routineId?: string | undefined;
  readonly notes?: string | undefined;
}

/** A session of the model as the contract's, checked by its rules. */
function sessionData(input: SessionInput, day: string, sortOrder: number): SessionData {
  const parsed = PlannedSessionData.safeParse({
    date: day,
    sortOrder,
    kind: input.kind,
    sport: input.sport ?? null,
    title: input.title ?? null,
    notes: input.notes ?? null,
    targets: {
      durationS: input.durationMin == null ? null : Math.round(input.durationMin * 60),
      distanceM: input.distanceKm == null ? null : Math.round(input.distanceKm * 1000),
      zone: input.zone ?? null,
    },
    routineId: input.routineId ?? null,
  });
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new ToolInputError(`Invalid session on ${day}: ${issue?.path.join('.')} ${issue?.message}`);
}

async function checkRoutines(
  ctx: ToolContext,
  sessions: readonly { readonly routineId?: string | null | undefined }[],
) {
  const ids = [...new Set(sessions.flatMap((s) => s.routineId ?? []))];
  if (ids.length === 0) return;
  const { rows } = await ctx.tx.execute(
    sql`select from app.routines where id = any(${`{${ids.join(',')}}`}::uuid[]) and deleted_at is null`,
  );
  if (rows.length < ids.length) throw new ToolInputError('No such routine; take its id from list_routines');
}

function explain(v: PlanViolation): string {
  switch (v.code) {
    case 'no_training':
      return 'it has no training';
    case 'outside_range':
      return `${v.date} is outside the plan`;
    case 'missing_duration':
      return `the session on ${v.date} has no duration`;
    case 'session_too_long':
      return `the session on ${v.date} is longer than ${PLAN_MAX_SESSION_S / 60} minutes`;
    case 'day_overloaded':
      return `${v.date} has more than ${PLAN_MAX_SESSIONS_PER_DAY} sessions`;
    case 'no_rest_day':
      return `week ${v.week} needs ${PLAN_MIN_REST_DAYS_PER_WEEK} day without training`;
    case 'load_jump':
      return `week ${v.week} has more than ${PLAN_MAX_WEEKLY_INCREASE * 100} % plus ${PLAN_WEEKLY_INCREASE_ALLOWANCE_S / 60} minutes above the highest earlier week`;
    // Only with the user's weekly limits, which this check isn't given.
    case 'too_many_training_days':
    case 'over_budget':
      return `week ${v.week} has too much training`;
  }
}

const createPlan = defineTool({
  name: 'create_training_plan',
  description: `Creates an active training plan with all its sessions in one call. Week 1 is the seven days from startDate, week 2 the next seven, and so on; leave days without training out, they become rest days. \`repeat\` uses a week several times in a row. Every week needs ${PLAN_MIN_REST_DAYS_PER_WEEK} day without training, at most ${PLAN_MAX_SESSIONS_PER_DAY} sessions a day, and at most ${PLAN_MAX_WEEKLY_INCREASE * 100} % plus ${PLAN_WEEKLY_INCREASE_ALLOWANCE_S / 60} minutes more training time than the highest week before it.`,
  input: z.object({
    name,
    goal: goal.optional().describe('The goal in the user’s own words'),
    focus: PlanFocus,
    startDate: date,
    weeks: z
      .array(
        z.object({
          repeat: z
            .int()
            .min(1)
            .max(MAX_WEEKS)
            .optional()
            .describe('How many weeks in a row look like this; default 1'),
          sessions: z
            .array(
              z.object({
                day: z.enum(DAYS),
                kind: z.enum(['endurance', 'strength']),
                sport,
                title,
                durationMin,
                ...targets,
                routineId,
                notes,
              }),
            )
            .max(14),
        }),
      )
      .min(1)
      .max(MAX_WEEKS),
  }),
  run: async (ctx, input) => {
    const weeks = input.weeks.flatMap(({ repeat = 1, sessions }) => Array.from({ length: repeat }, () => sessions));
    if (weeks.length > MAX_WEEKS) throw new ToolInputError(`A plan has at most ${MAX_WEEKS} weeks`);
    await checkRoutines(ctx, weeks.flat());
    const firstDay = new Date(input.startDate).getUTCDay();
    const perDay = new Map<string, number>();
    const sessions = weeks.flatMap((week, index) =>
      week.map((s) => {
        const day = addDays(input.startDate, index * 7 + ((DAYS.indexOf(s.day) - firstDay + 7) % 7));
        const sortOrder = perDay.get(day) ?? 0;
        perDay.set(day, sortOrder + 1);
        return sessionData(s, day, sortOrder);
      }),
    );
    const days = weeks.length * 7;
    const endDate = addDays(input.startDate, days - 1);
    const violations = planViolations({
      startDate: input.startDate,
      endDate,
      sessions: sessions.map((s) => ({ date: s.date, kind: s.kind, durationS: s.targets.durationS })),
    });
    if (violations.length > 0)
      throw new ToolInputError(`Not saved, change the plan: ${violations.slice(0, 5).map(explain).join('; ')}`);
    const planId = await insertPlan(
      ctx.tx,
      {
        name: input.name,
        goal: input.goal ?? null,
        focus: input.focus,
        startDate: input.startDate,
        endDate,
        sessions: [...sessions, ...restSessions(input.startDate, days, perDay)],
      },
      { prompt: coachChatPromptRef, modelId: ctx.modelId },
    );
    const card = await planCard(ctx.tx, 'created', planId);
    ctx.change({
      card,
      rows: [planRow('training_plan_tree', planId, undefined, await planState(ctx.tx, 'training_plan_tree', planId))!],
    });
    return changeSummary(card);
  },
});

const updatePlanTool = defineTool({
  name: 'update_training_plan',
  description:
    'Changes a training plan’s name, goal, focus, dates or status: `archived` puts it away, `active` takes it up again, `completed` when it is done. New dates don’t move its sessions; change those with change_planned_sessions.',
  input: z.object({
    id,
    name: name.optional(),
    goal: goal.nullable().optional(),
    focus: PlanFocus.optional(),
    status: PlanStatus.optional(),
    startDate: date.optional(),
    endDate: date.optional(),
  }),
  run: async (ctx, { id: planId, ...changes }) => {
    await ctx.tx.execute(sql`select app.sync_begin()`);
    const before = await planState(ctx.tx, 'training_plan', planId);
    if (before === undefined) throw new ToolInputError('No such training plan');
    await explained(updatePlan(ctx.tx, planId, changes), 'The plan must end after it starts and within a year');
    const row = planRow('training_plan', planId, before, await planState(ctx.tx, 'training_plan', planId));
    if (row === undefined) throw new ToolInputError('Nothing to change');
    const card = await planCard(ctx.tx, 'updated', planId);
    ctx.change({ card, rows: [row] });
    return changeSummary(card);
  },
});

const deletePlanTool = defineTool({
  name: 'delete_training_plan',
  description:
    'Deletes a training plan with all its sessions; the activities and workouts stay. Only when the user asks for it; to put a plan away, archive it.',
  input: z.object({ id }),
  run: async (ctx, input) => {
    await ctx.tx.execute(sql`select app.sync_begin()`);
    const before = await planState(ctx.tx, 'training_plan_tree', input.id);
    const card = await planCard(ctx.tx, 'deleted', input.id);
    await deletePlan(ctx.tx, input.id);
    ctx.change({ card, rows: [planRow('training_plan_tree', input.id, before, undefined)!] });
    return changeSummary(card);
  },
});

const changeSessions = defineTool({
  name: 'change_planned_sessions',
  description:
    'Changes the sessions of one training plan, all in one call: adds new ones, changes some (another day moves it; status `skipped` drops it but keeps it visible, `planned` reopens it, `done` marks it done without a recording; completedBy links the activity or workout that did it) and removes some. Take the ids from get_planned_sessions and give only the fields to change. A session that an activity or workout completed keeps its day, kind and sport. An empty rest day that gets training is removed by itself; one with a title or a note stays unless you remove it.',
  input: z.object({
    planId: id.optional().describe('For `add`: the plan; leave it out if only one is active'),
    add: z
      .array(
        z.object({
          date,
          kind: PlannedSessionKind,
          sport,
          title: title.optional(),
          durationMin: durationMin.optional(),
          ...targets,
          routineId,
          notes,
        }),
      )
      .max(MAX_CHANGES)
      .optional(),
    update: z
      .array(
        z.object({
          id,
          date: date.optional(),
          kind: PlannedSessionKind.optional().describe('Only to change it, e.g. to rest'),
          sport,
          title: title.nullable().optional(),
          durationMin: durationMin.nullable().optional(),
          ...targets,
          routineId: routineId.nullable(),
          status: z.enum(['planned', 'skipped', 'done']).optional(),
          completedBy: id
            .nullable()
            .optional()
            .describe('The activity (endurance) or workout (strength) that did it; null removes the link'),
        }),
      )
      .max(MAX_CHANGES)
      .optional(),
    remove: z.array(id).max(MAX_CHANGES).optional().describe('Only if the user wants them gone; else skip them'),
  }),
  run: async (ctx, { add = [], update = [], remove = [], planId: given }) => {
    const { tx } = ctx;
    const named = [...update.map((u) => u.id), ...remove];
    if (named.length + add.length === 0) throw new ToolInputError('Nothing to change');
    if (new Set(named).size < named.length) throw new ToolInputError('A session is named twice');
    await checkRoutines(ctx, [...add, ...update]);
    // Takes the sync lock and settles links to deleted activities first, so the states below are only this change's.
    await reopenOrphanedSessions(tx);
    const current = new Map(
      (await readSessions(tx, sql`s.id = any(${`{${named.join(',')}}`}::uuid[])`)).map((s) => [s.id, s]),
    );
    const missing = named.find((sessionId) => !current.has(sessionId));
    if (missing !== undefined) throw new ToolInputError(`No such session: ${missing}`);
    const plans = new Set([...current.values()].map((s) => s.planId));
    if (given !== undefined) plans.add(given);
    if (plans.size === 0) {
      const active = await readPlans(tx, sql`p.status = 'active'`);
      if (active.length !== 1)
        throw new ToolInputError(
          active.length === 0 ? 'There is no active plan; create one first' : 'Several plans are active: give planId',
        );
      plans.add(active[0]!.id);
    }
    if (plans.size > 1) throw new ToolInputError('Change the sessions of one plan per call');
    const plan = await lockPlan(tx, [...plans][0]!);

    const linkOf = (u: (typeof update)[number]): CompletionRef | undefined => {
      if (u.completedBy == null) return undefined;
      const kind = u.kind ?? current.get(u.id)!.kind;
      return { kind: kind === 'strength' ? 'workout' : 'activity', id: u.completedBy };
    };
    const states = new Map<string, PlanState>();
    const remember = async (sessions: readonly string[]) => {
      for (const sessionId of sessions)
        if (!states.has(sessionId)) states.set(sessionId, await planState(tx, 'planned_session', sessionId));
    };
    await remember(named);
    // Sessions that lose their link because it moves here.
    const links = update.flatMap((u) => linkOf(u)?.id ?? []);
    const losing = await readSessions(
      tx,
      sql`coalesce(s.completed_activity_id, s.completed_workout_id) = any(${`{${links.join(',')}}`}::uuid[])`,
    );
    await remember(losing.map((s) => s.id));
    for (const s of losing) current.set(s.id, s);

    for (const sessionId of remove) await deleteSession(tx, sessionId);
    for (const u of update) await applyUpdate(ctx, u, current.get(u.id)!, linkOf(u));
    const added = await addSessions(tx, plan.id, await withOrder(ctx, plan.id, add));
    for (const sessionId of added) states.set(sessionId, undefined);

    // A day that got training is no rest day anymore. What the user wrote on one stays.
    const trained = [
      ...add.filter((s) => s.kind !== 'rest').map((s) => s.date),
      ...update.flatMap((u) =>
        u.date === undefined || (u.kind ?? current.get(u.id)!.kind) === 'rest' ? [] : [u.date],
      ),
    ];
    const rests = (
      await readSessions(
        tx,
        sql`s.plan_id = ${plan.id} and s.kind = 'rest' and s.date = any(${`{${trained.join(',')}}`}::date[])`,
      )
    ).filter((s) => !states.has(s.id) && s.title === null && s.notes === null);
    await remember(rests.map((s) => s.id));
    for (const s of rests) {
      current.set(s.id, s);
      await deleteSession(tx, s.id);
    }

    const rows = [];
    const changed: CoachPlanSession[] = [];
    for (const [sessionId, before] of states) {
      const row = planRow('planned_session', sessionId, before, await planState(tx, 'planned_session', sessionId));
      if (row === undefined) continue;
      rows.push(row);
      const old = current.get(sessionId);
      const now = await readSession(tx, sessionId);
      if (now === undefined) changed.push(cardSession(old!, 'removed'));
      else if (old === undefined) changed.push(cardSession(now, 'added'));
      else changed.push(cardSession(now, 'changed', old.date === now.date ? null : old.date));
    }
    if (rows.length === 0) throw new ToolInputError('Nothing to change: the sessions are like that already');
    const card = sessionsCard(plan, changed);
    ctx.change({ card, rows });
    return changeSummary(card);
  },
});

type SessionUpdate = {
  readonly [K in 'durationMin' | 'distanceKm' | 'zone']?: number | null | undefined;
} & {
  readonly id: string;
  readonly date?: string | undefined;
  readonly kind?: SessionData['kind'] | undefined;
  readonly sport?: ActivitySport | undefined;
  readonly title?: string | null | undefined;
  readonly routineId?: string | null | undefined;
  readonly status?: 'planned' | 'skipped' | 'done' | undefined;
  readonly completedBy?: string | null | undefined;
};

/** Says what can be wrong where the shared writes only refuse: the model can't correct a bare `bad_request`. */
async function explained<T>(write: Promise<T>, hint: string): Promise<T> {
  try {
    return await write;
  } catch (error) {
    if (error instanceof ProblemException && error.code === 'bad_request') throw new ToolInputError(hint);
    throw error;
  }
}

async function applyUpdate(ctx: ToolContext, u: SessionUpdate, current: PlannedSession, link?: CompletionRef) {
  const { id: sessionId, durationMin: minutes, distanceKm: km, zone, completedBy, ...fields } = u;
  if (completedBy === null) await unlinkSession(ctx.tx, sessionId);
  const changesTargets = minutes !== undefined || km !== undefined || zone !== undefined;
  // A rest day has no targets to start from; another kind keeps those not given.
  const base = fields.kind === 'rest' ? undefined : current.targets;
  if (changesTargets || Object.values(fields).some((v) => v !== undefined))
    await explained(
      updateSession(ctx.tx, sessionId, {
        ...fields,
        ...(changesTargets
          ? {
              targets: {
                durationS: minutes === undefined ? (base?.durationS ?? null) : minutes && Math.round(minutes * 60),
                distanceM: km === undefined ? (base?.distanceM ?? null) : km && Math.round(km * 1000),
                zone: zone === undefined ? (base?.zone ?? null) : zone,
                // The interval workout of a synced Watch session stays; a strength session can't have one.
                workout: (fields.kind ?? current.kind) === 'endurance' ? (base?.workout ?? null) : null,
              },
            }
          : {}),
      }),
      `Session ${sessionId} can’t be like that: endurance needs a sport and has no routine, strength has no sport, rest has neither and no targets`,
    );
  if (link !== undefined)
    await explained(linkSession(ctx.tx, sessionId, link), 'A rest day has nothing that completes it');
}

/** The new sessions as the contract's, each after those its day has already. */
async function withOrder(
  ctx: ToolContext,
  planId: string,
  add: readonly (SessionInput & { readonly date: string })[],
): Promise<SessionData[]> {
  const next = new Map<string, number>();
  const { rows } = await ctx.tx.execute<{ date: string; next: number }>(
    sql`select date::text, max(sort_order) + 1 as next from app.planned_sessions where plan_id = ${planId} group by date`,
  );
  for (const row of rows) next.set(row.date, row.next);
  return add.map((s) => {
    const order = Math.min(next.get(s.date) ?? 0, 100);
    next.set(s.date, order + 1);
    return sessionData(s, s.date, order);
  });
}

export const PLAN_WRITE_TOOLS: readonly CoachTool[] = [createPlan, updatePlanTool, deletePlanTool, changeSessions];
