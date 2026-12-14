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
import { readPlans, readSession, readSessions } from './read.js';
import { addSessions, deletePlan, insertPlan, updatePlan } from './write.js';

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
    const id = await insertPlan(tx, parsed.data);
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
    return updatePlan(tx, id, parsed.data);
  }

  @Delete(':id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async remove(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    await deletePlan(tx, id);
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
    const [sessionId] = await addSessions(tx, id, [parsed.data]);
    return (await readSession(tx, sessionId!))!;
  }

  private async detail(tx: Transaction, id: string): Promise<TrainingPlanDetail> {
    const [plan] = await readPlans(tx, sql`p.id = ${id}`);
    if (plan === undefined) throw new ProblemException('not_found');
    return { ...plan, sessions: await readSessions(tx, sql`s.plan_id = ${id}`) };
  }
}

@Module({ controllers: [PlansController, PlannedSessionsController] })
export class PlansModule {}
