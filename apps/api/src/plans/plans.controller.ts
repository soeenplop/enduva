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
  type PlanAdaptation,
  PlanCreate,
  type PlannedSession,
  PlannedSessionData,
  PlanUpdate,
  type TrainingPlan,
  type TrainingPlanDetail,
  type TrainingPlanDraft,
  type TrainingPlanList,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { assertHealthDataConsent, hasActiveConsent } from '../consent/consent.js';
import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import { readAdaptations, requestAdaptation } from './adaptation.js';
import { PlannedSessionsController } from './planned-sessions.controller.js';
import { readPlans, readSession, readSessions } from './read.js';
import { acceptDraft, addSessions, DRAFT_DAYS, deletePlan, insertPlan, updatePlan } from './write.js';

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

  /** The newest draft of the last `DRAFT_DAYS` days (#695); a draft is never served by the other reads. */
  @Get('draft')
  @Header('Cache-Control', 'no-store')
  async draft(@RequestTx() tx: Transaction): Promise<TrainingPlanDraft> {
    const [plan] = await readPlans(tx, sql`p.created_at > now() - make_interval(days => ${DRAFT_DAYS})`, true);
    if (plan === undefined) return {};
    return { plan: { ...plan, sessions: await readSessions(tx, sql`s.plan_id = ${plan.id}`, true) } };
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

  /** Accepts a generated plan: the draft becomes `active` (#695). A plan accepted already is returned as it is. */
  @Post(':id/accept')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async accept(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<TrainingPlanDetail> {
    await acceptDraft(tx, id);
    return this.detail(tx, id);
  }

  /**
   * Queues the adaptation of the plan's current week now (task 4.5); the worker otherwise runs it weekly. It reads health
   * data (RPE, training load), so it needs the consent.
   */
  @Post(':id/adaptations')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  async adapt(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<PlanAdaptation> {
    await assertHealthDataConsent(tx);
    return requestAdaptation(tx, id);
  }

  private async detail(tx: Transaction, id: string): Promise<TrainingPlanDetail> {
    const [plan] = await readPlans(tx, sql`p.id = ${id}`);
    if (plan === undefined) throw new ProblemException('not_found');
    const sessions = await readSessions(tx, sql`s.plan_id = ${id}`);
    // Its reasons come from health data: shown only with the consent.
    const [adaptation] = (await hasActiveConsent(tx, 'health_data'))
      ? await readAdaptations(tx, sql`a.plan_id = ${id}`)
      : [];
    return { ...plan, sessions, ...(adaptation === undefined ? {} : { adaptation }) };
  }
}

@Module({ controllers: [PlansController, PlannedSessionsController] })
export class PlansModule {}
