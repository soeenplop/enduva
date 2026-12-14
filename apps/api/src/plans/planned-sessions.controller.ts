import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Put,
  Query,
} from '@nestjs/common';
import {
  type PlannedSession,
  PlannedSessionCompletion,
  type PlannedSessionList,
  PlannedSessionListQuery,
  PlannedSessionUpdate,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import { readSessions } from './read.js';
import { deleteSession, linkSession, sessionOf, unlinkSession, updateSession } from './write.js';

/**
 * Planned sessions (task 4.1, ADR-0009): the calendar's range query, edits (move, skip, reopen) and the manual link to
 * the activity or workout that completed a session. Sessions are added through their plan (`POST /v1/plans/{id}/sessions`).
 */
@Controller('planned-sessions')
export class PlannedSessionsController {
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@RequestTx() tx: Transaction, @Query() query: unknown): Promise<PlannedSessionList> {
    const parsed = PlannedSessionListQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    const { from, to, planId } = parsed.data;
    const plan = planId === undefined ? sql`p.status = 'active'` : sql`s.plan_id = ${planId}`;
    return { items: await readSessions(tx, sql`${plan} and s.date between ${from}::date and ${to}::date`) };
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  async get(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<PlannedSession> {
    return sessionOf(tx, id);
  }

  /**
   * Changes the fields sent. A new day for an open session makes it `moved`, keeping the first planned day in
   * `original_date`; back on that day it is `planned` again. While a link exists, day, sport and status stay.
   */
  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  async update(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ): Promise<PlannedSession> {
    const parsed = PlannedSessionUpdate.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    return updateSession(tx, id, parsed.data);
  }

  @Delete(':id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async remove(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    await deleteSession(tx, id);
  }

  /**
   * Links the activity (endurance session) or workout (strength session) that completed the session, whatever its
   * sport or day: the user's choice wins over matching. The activity's or workout's link to another session moves here.
   */
  @Put(':id/completion')
  @Header('Cache-Control', 'no-store')
  async link(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ): Promise<PlannedSession> {
    const parsed = PlannedSessionCompletion.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    const { activityId, workoutId } = parsed.data;
    return linkSession(
      tx,
      id,
      activityId !== null ? { kind: 'activity', id: activityId } : { kind: 'workout', id: workoutId! },
    );
  }

  /** Removes the session's link; the session reopens. Matching won't link the same activity or workout again. */
  @Delete(':id/completion')
  @Header('Cache-Control', 'no-store')
  async unlink(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<PlannedSession> {
    return unlinkSession(tx, id);
  }
}
