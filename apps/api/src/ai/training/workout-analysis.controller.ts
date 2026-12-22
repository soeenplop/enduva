import { Controller, Get, Header, HttpCode, Inject, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import type { WorkoutAnalysis } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { assertHealthDataConsent } from '../../consent/consent.js';
import { RequestTx } from '../../db/request-transaction.js';
import { ProblemException } from '../../problem/problem.js';
import type { ModelRegistry } from '../models.js';
import { AI_DAILY_QUOTA, AI_MODELS } from '../tokens.js';
import { tryLockAiQuota, withinQuota } from '../usage.js';
import { assertAiSwitchedOn } from '../egress.js';
import { analysisConsented } from './analysis.js';
import { queueWorkoutAnalysis } from './workout-analysis.js';

type Row = {
  status: 'pending' | 'ready' | 'failed';
  text: string | null;
  locale: 'de' | 'en' | null;
  prompt: string | null;
  model_id: string | null;
  requested_at: string;
  completed_at: string | null;
};

/** The stored analysis of a workout of the transaction's user, if any. */
export async function storedWorkoutAnalysis(tx: Transaction, workoutId: string): Promise<WorkoutAnalysis | undefined> {
  const row = (
    await tx.execute<Row>(
      sql`select status, text, locale, prompt, model_id,
                 to_json(requested_at)#>>'{}' as requested_at, to_json(completed_at)#>>'{}' as completed_at
          from app.workout_analyses where workout_id = ${workoutId}`,
    )
  ).rows[0];
  if (row === undefined) return undefined;
  return {
    status: row.status,
    ...(row.text === null ? {} : { text: row.text }),
    ...(row.locale === null ? {} : { locale: row.locale }),
    ...(row.prompt === null ? {} : { prompt: row.prompt }),
    ...(row.model_id === null ? {} : { model: row.model_id }),
    requestedAt: row.requested_at,
    ...(row.completed_at === null ? {} : { completedAt: row.completed_at }),
  };
}

/**
 * The AI analysis of a strength workout (#520), like an activity's (analysis.controller.ts): reading it needs the
 * health-data consent, queuing one also the AI training/coach consent and quota, taken under the user's quota lock.
 * Only a finished workout is analysed.
 */
@Controller('workouts/:id/analysis')
export class WorkoutAnalysisController {
  constructor(
    @Inject(AI_MODELS) private readonly models: ModelRegistry | undefined,
    @Inject(AI_DAILY_QUOTA) private readonly quota: number,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async get(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<WorkoutAnalysis> {
    await this.finishedWorkout(tx, id);
    const stored = await storedWorkoutAnalysis(tx, id);
    if (stored !== undefined) return stored;
    if (this.models === undefined) return { status: 'unavailable', reason: 'not_configured' };
    if (!(await analysisConsented(tx))) return { status: 'unavailable', reason: 'ai_consent_required' };
    return { status: 'none' };
  }

  @Post('regenerate')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  async regenerate(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<WorkoutAnalysis> {
    await this.finishedWorkout(tx, id, true);
    if (this.models === undefined) throw new ProblemException('ai_unavailable');
    await assertAiSwitchedOn(tx);
    if (!(await analysisConsented(tx))) throw new ProblemException('ai_consent_required');
    const current = await storedWorkoutAnalysis(tx, id);
    if (current?.status === 'pending') return current;
    if (!(await tryLockAiQuota(tx))) throw new ProblemException('rate_limited');
    if (!(await withinQuota(tx, this.quota))) throw new ProblemException('ai_quota_exceeded');
    await queueWorkoutAnalysis(tx, id);
    return (await storedWorkoutAnalysis(tx, id))!;
  }

  /** `404` unless the workout is a live, finished one of the user; `403` without the health-data consent. */
  private async finishedWorkout(tx: Transaction, id: string, lock = false): Promise<void> {
    await assertHealthDataConsent(tx);
    const { rows } = await tx.execute(
      sql`select from app.workouts where id = ${id} and deleted_at is null and ended_at is not null
          ${lock ? sql`for share` : sql``}`,
    );
    if (rows.length === 0) throw new ProblemException('not_found');
  }
}
