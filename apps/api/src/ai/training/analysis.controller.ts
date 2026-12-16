import { Controller, Get, Header, HttpCode, Inject, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import type { ActivityAnalysis } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { assertHealthDataConsent } from '../../consent/consent.js';
import { RequestTx } from '../../db/request-transaction.js';
import { ProblemException } from '../../problem/problem.js';
import { AI_DAILY_QUOTA, AI_MODELS } from '../tokens.js';
import type { ModelRegistry } from '../models.js';
import { tryLockAiQuota, withinQuota } from '../usage.js';
import { assertAiSwitchedOn } from '../egress.js';
import { analysisConsented, queueAnalysis } from './analysis.js';

type Row = {
  status: 'pending' | 'ready' | 'failed';
  text: string | null;
  locale: 'de' | 'en' | null;
  prompt: string | null;
  model_id: string | null;
  requested_at: string;
  completed_at: string | null;
};

/** The stored analysis of an activity of the transaction's user, if any. */
export async function storedAnalysis(tx: Transaction, activityId: string): Promise<ActivityAnalysis | undefined> {
  const row = (
    await tx.execute<Row>(
      sql`select status, text, locale, prompt, model_id,
                 to_json(requested_at)#>>'{}' as requested_at, to_json(completed_at)#>>'{}' as completed_at
          from app.activity_analyses where activity_id = ${activityId}`,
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
 * The AI analysis of an activity (task 1.9). Reading it is reading health data (`403 consent_required` without the
 * consent); queuing one also needs the AI training/coach consent and quota. Without a provider nothing is queued.
 * The quota is checked under the user's quota lock, which a routine generation holds through its model call: while
 * one runs, a request is refused with `rate_limited` instead of waiting, so the two can't both take the last slot.
 */
@Controller('activities/:id/analysis')
export class ActivityAnalysisController {
  constructor(
    @Inject(AI_MODELS) private readonly models: ModelRegistry | undefined,
    @Inject(AI_DAILY_QUOTA) private readonly quota: number,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async get(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<ActivityAnalysis> {
    await this.liveActivity(tx, id);
    const stored = await storedAnalysis(tx, id);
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
  ): Promise<ActivityAnalysis> {
    await this.liveActivity(tx, id);
    if (this.models === undefined) throw new ProblemException('ai_unavailable');
    await assertAiSwitchedOn(tx);
    if (!(await analysisConsented(tx))) throw new ProblemException('ai_consent_required');
    const current = await storedAnalysis(tx, id);
    if (current?.status === 'pending') return current;
    if (!(await tryLockAiQuota(tx))) throw new ProblemException('rate_limited');
    if (!(await withinQuota(tx, this.quota))) throw new ProblemException('ai_quota_exceeded');
    await queueAnalysis(tx, id);
    return (await storedAnalysis(tx, id))!;
  }

  /** `404` unless the activity is a live one of the user; `403` without the health-data consent. */
  private async liveActivity(tx: Transaction, id: string): Promise<void> {
    await assertHealthDataConsent(tx);
    const { rows } = await tx.execute(sql`select from app.activities where id = ${id} and deleted_at is null`);
    if (rows.length === 0) throw new ProblemException('not_found');
  }
}
