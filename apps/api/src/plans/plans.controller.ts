import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Module,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import {
  isValidPlanRange,
  PLAN_MAX_SESSIONS,
  PlanCreate,
  type PlannedSession,
  PlannedSessionData,
  PlanUpdate,
  type TrainingPlan,
  type TrainingPlanDetail,
  type TrainingPlanList,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import { PlannedSessionsController } from './planned-sessions.controller.js';
import { insertSessions, readPlans, readSession, readSessions } from './read.js';

const PLAN_FIELDS = {
  name: 'name',
  goal: 'goal',
  focus: 'focus',
  status: 'status',
  startDate: 'start_date',
  endDate: 'end_date',
} as const satisfies Record<keyof PlanUpdate, string>;

/**
 * Training plans (task 4.1, ADR-0009): REST only, not synced; the last write wins. Plans hold no health data of their
 * own, so they need no consent; the activities and workouts that complete their sessions are linked by id.
 */
@Controller('plans')
export class PlansController {
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@RequestTx() tx: Transaction): Promise<TrainingPlanList> {
    return { items: await readPlans(tx) };
  }

  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async create(@RequestTx() tx: Transaction, @Body() body: unknown): Promise<TrainingPlanDetail> {
    const parsed = PlanCreate.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    const p = parsed.data;
    const { rows } = await tx.execute<{ id: string }>(
      sql`insert into app.training_plans (user_id, name, goal, focus, source, start_date, end_date)
          values (app.current_user_id(), ${p.name}, ${p.goal}, ${p.focus}, 'manual', ${p.startDate}, ${p.endDate})
          returning id`,
    );
    const id = rows[0]!.id;
    await insertSessions(tx, id, p.sessions);
    return this.detail(tx, id);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  async get(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<TrainingPlanDetail> {
    return this.detail(tx, id);
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  async update(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ): Promise<TrainingPlan> {
    const parsed = PlanUpdate.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    const current = await this.plan(tx, id, true);
    const changes = parsed.data;
    const range = { startDate: changes.startDate ?? current.startDate, endDate: changes.endDate ?? current.endDate };
    if (!isValidPlanRange(range)) throw new ProblemException('bad_request');
    const sets = Object.entries(changes).map(
      ([field, value]) => sql`${sql.identifier(PLAN_FIELDS[field as keyof PlanUpdate])} = ${value ?? null}`,
    );
    if (sets.length > 0)
      await tx.execute(sql`update app.training_plans set ${sql.join(sets, sql`, `)} where id = ${id}`);
    return this.plan(tx, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async remove(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    // Deleting the plan locks all its sessions: the feed lock first, as matching in a sync batch holds sessions too.
    await tx.execute(sql`select app.sync_begin()`);
    const { rowCount } = await tx.execute(
      sql`delete from app.training_plans where id = ${id} and user_id = app.current_user_id()`,
    );
    if ((rowCount ?? 0) === 0) throw new ProblemException('not_found');
  }

  @Post(':id/sessions')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async addSession(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ): Promise<PlannedSession> {
    const parsed = PlannedSessionData.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    // Locks the plan, so concurrent adds count each other.
    await this.plan(tx, id, true);
    const { rows } = await tx.execute<{ count: number }>(
      sql`select count(*)::int as count from app.planned_sessions where plan_id = ${id}`,
    );
    if (rows[0]!.count >= PLAN_MAX_SESSIONS) throw new ProblemException('planned_session_limit');
    const [sessionId] = await insertSessions(tx, id, [parsed.data]);
    return (await readSession(tx, sessionId!))!;
  }

  /** The user's plan, locked for the transaction with `lock`; `not_found` without one. */
  private async plan(tx: Transaction, id: string, lock = false): Promise<TrainingPlan> {
    if (lock) await tx.execute(sql`select 1 from app.training_plans where id = ${id} for update`);
    const [plan] = await readPlans(tx, sql`p.id = ${id}`);
    if (plan === undefined) throw new ProblemException('not_found');
    return plan;
  }

  private async detail(tx: Transaction, id: string): Promise<TrainingPlanDetail> {
    const plan = await this.plan(tx, id);
    return { ...plan, sessions: await readSessions(tx, sql`s.plan_id = ${id}`) };
  }
}

@Module({ controllers: [PlansController, PlannedSessionsController] })
export class PlansModule {}
