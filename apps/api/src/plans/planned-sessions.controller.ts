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
  PlannedSessionData,
  type PlannedSessionList,
  PlannedSessionListQuery,
  PlannedSessionUpdate,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import { type CompletionRef, REOPEN, reopenOrphanedSessions, unlinkCompletion } from './completion.js';
import { readSession, readSessions } from './read.js';

const linked = (s: PlannedSession) => s.completedActivityId !== null || s.completedWorkoutId !== null;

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
    await reopenOrphanedSessions(tx);
    const plan = planId === undefined ? sql`p.status = 'active'` : sql`s.plan_id = ${planId}`;
    return { items: await readSessions(tx, sql`${plan} and s.date between ${from}::date and ${to}::date`) };
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  async get(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<PlannedSession> {
    return this.session(tx, id);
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
    const current = await this.session(tx, id, true);
    const u = parsed.data;
    const date = u.date ?? current.date;
    const sport = u.sport ?? (current.sport as PlannedSessionData['sport']);
    if (linked(current) && (date !== current.date || sport !== current.sport || (u.status ?? 'done') !== 'done'))
      throw new ProblemException('planned_session_completed');
    // The merged session follows the rules of a new one (kind, sport, routine, targets).
    const merged = PlannedSessionData.safeParse({
      date,
      sortOrder: u.sortOrder ?? current.sortOrder,
      title: u.title === undefined ? current.title : u.title,
      notes: u.notes === undefined ? current.notes : u.notes,
      targets: u.targets ?? current.targets,
      routineId: u.routineId === undefined ? current.routineId : u.routineId,
      kind: current.kind,
      sport,
    });
    if (!merged.success) throw new ProblemException('bad_request');

    let originalDate = current.originalDate;
    if (date !== current.date) {
      originalDate ??= current.date;
      if (date === originalDate) originalDate = null;
    }
    const requested = u.status ?? current.status;
    const open = requested === 'planned' || requested === 'moved';
    const status = open ? (originalDate === null ? 'planned' : 'moved') : requested;

    const s = merged.data;
    await tx.execute(
      sql`update app.planned_sessions
          set date = ${s.date}, original_date = ${originalDate}, sort_order = ${s.sortOrder}, title = ${s.title},
              notes = ${s.notes}, targets = ${JSON.stringify(s.targets)}::jsonb, sport = ${s.sport},
              routine_id = ${s.routineId}, status = ${status}
          where id = ${id}`,
    );
    return this.session(tx, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async remove(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    const { rowCount } = await tx.execute(
      sql`delete from app.planned_sessions where id = ${id} and user_id = app.current_user_id()`,
    );
    if ((rowCount ?? 0) === 0) throw new ProblemException('not_found');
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
    const ref: CompletionRef =
      activityId !== null ? { kind: 'activity', id: activityId } : { kind: 'workout', id: workoutId! };
    // The user's feed lock first, as sync push, the stream upload and the worker take it before any row (#583): a
    // batched push holds the sessions it matched while it writes the next activity, so locking that activity here
    // first could deadlock. It also serializes manual links that move completions between the same sessions.
    await tx.execute(sql`select app.sync_begin()`);
    const table = sql.raw(ref.kind === 'activity' ? 'app.activities' : 'app.workouts');
    const { rows } = await tx.execute(
      sql`select 1 from ${table} where id = ${ref.id} and deleted_at is null for update`,
    );
    const session = await this.session(tx, id, true);
    if (rows.length === 0) throw new ProblemException('not_found');
    if (session.kind !== (ref.kind === 'activity' ? 'endurance' : 'strength'))
      throw new ProblemException('bad_request');
    if ((ref.kind === 'activity' ? session.completedActivityId : session.completedWorkoutId) === ref.id) {
      // Confirming an automatic link makes it the user's, so a later edit of the activity no longer moves it.
      if (session.completionSource !== 'manual')
        await tx.execute(sql`update app.planned_sessions set completion_source = 'manual' where id = ${id}`);
      return this.session(tx, id);
    }
    await unlinkCompletion(tx, ref);
    await tx.execute(
      sql`update app.planned_sessions
          set status = 'done', completed_activity_id = ${activityId}, completed_workout_id = ${workoutId},
              completion_source = 'manual'
          where id = ${id}`,
    );
    return this.session(tx, id);
  }

  /** Removes the session's link; the session reopens. Matching won't link the same activity or workout again. */
  @Delete(':id/completion')
  @Header('Cache-Control', 'no-store')
  async unlink(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<PlannedSession> {
    await tx.execute(sql`select app.sync_begin()`);
    const session = await this.session(tx, id, true);
    if (!linked(session)) return session;
    await tx.execute(sql`update app.planned_sessions set ${REOPEN} where id = ${id}`);
    return this.session(tx, id);
  }

  /** The user's session, locked for the transaction with `lock`; `not_found` without one. */
  private async session(tx: Transaction, id: string, lock = false): Promise<PlannedSession> {
    await reopenOrphanedSessions(tx);
    if (lock) await tx.execute(sql`select 1 from app.planned_sessions where id = ${id} for update`);
    const session = await readSession(tx, id);
    if (session === undefined) throw new ProblemException('not_found');
    return session;
  }
}
