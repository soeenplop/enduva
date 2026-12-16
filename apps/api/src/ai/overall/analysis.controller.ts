import { Controller, Get, Header, HttpCode, Inject, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import {
  OVERALL_ANALYSIS_LIST_MAX,
  type OverallAnalysis,
  type OverallAnalysisList,
  type OverallAnalysisOutput,
  type OverallAnalysisWindow,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { type SQL, sql } from 'drizzle-orm';

import { assertHealthDataConsent } from '../../consent/consent.js';
import { RequestTx } from '../../db/request-transaction.js';
import { ProblemException } from '../../problem/problem.js';
import type { ModelRegistry } from '../models.js';
import { AI_DAILY_QUOTA, AI_MODELS } from '../tokens.js';
import { tryLockAiQuota, withinQuota } from '../usage.js';
import { assertAiSwitchedOn } from '../egress.js';
import { overallAnalysisConsented } from './analysis.js';

type Row = {
  id: string;
  status: OverallAnalysis['status'];
  output: OverallAnalysisOutput | null;
  input_summary: OverallAnalysisWindow | null;
  locale: 'de' | 'en' | null;
  prompt: string | null;
  model_id: string | null;
  requested_at: string;
  completed_at: string | null;
};

/** The user's versions matching `where`, newest first; with the output or without. */
async function versions(tx: Transaction, where: SQL, withOutput: boolean, limit: number): Promise<OverallAnalysis[]> {
  const { rows } = await tx.execute<Row>(
    sql`select id, status, ${withOutput ? sql`output` : sql`null::jsonb as output`}, input_summary, locale, prompt,
               model_id, to_json(requested_at)#>>'{}' as requested_at, to_json(completed_at)#>>'{}' as completed_at
        from app.overall_analyses where user_id = app.current_user_id() and ${where}
        order by requested_at desc, id limit ${limit}`,
  );
  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    ...(row.output === null ? {} : { output: row.output }),
    ...(row.input_summary === null ? {} : { window: row.input_summary }),
    ...(row.locale === null ? {} : { locale: row.locale }),
    ...(row.prompt === null ? {} : { prompt: row.prompt }),
    ...(row.model_id === null ? {} : { model: row.model_id }),
    requestedAt: row.requested_at,
    ...(row.completed_at === null ? {} : { completedAt: row.completed_at }),
  }));
}

/**
 * The overall AI analysis and its versions (#520). Reading them is reading health data (`403 consent_required`
 * without the consent); generating one also needs the AI training/coach consent and quota. The quota is checked
 * under the user's quota lock without waiting, like the activity analysis's regenerate: while a routine generation
 * holds it, a request is refused with `rate_limited`.
 */
@Controller('ai/overall-analyses')
export class OverallAnalysisController {
  constructor(
    @Inject(AI_MODELS) private readonly models: ModelRegistry | undefined,
    @Inject(AI_DAILY_QUOTA) private readonly quota: number,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@RequestTx() tx: Transaction): Promise<OverallAnalysisList> {
    await assertHealthDataConsent(tx);
    const availability =
      this.models === undefined
        ? 'not_configured'
        : (await overallAnalysisConsented(tx))
          ? 'available'
          : 'ai_consent_required';
    return { availability, versions: await versions(tx, sql`true`, false, OVERALL_ANALYSIS_LIST_MAX) };
  }

  @Post()
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  async generate(@RequestTx() tx: Transaction): Promise<OverallAnalysis> {
    await assertHealthDataConsent(tx);
    if (this.models === undefined) throw new ProblemException('ai_unavailable');
    await assertAiSwitchedOn(tx);
    if (!(await overallAnalysisConsented(tx))) throw new ProblemException('ai_consent_required');
    const pending = sql`status = 'pending'`;
    const [current] = await versions(tx, pending, false, 1);
    if (current !== undefined) return current;
    if (!(await tryLockAiQuota(tx))) throw new ProblemException('rate_limited');
    if (!(await withinQuota(tx, this.quota))) throw new ProblemException('ai_quota_exceeded');
    await tx.execute(sql`delete from app.overall_analyses where user_id = app.current_user_id() and status = 'failed'`);
    await tx.execute(
      sql`insert into app.overall_analyses (user_id, status) values (app.current_user_id(), 'pending')
          on conflict do nothing`,
    );
    return (await versions(tx, pending, false, 1))[0]!;
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  async get(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<OverallAnalysis> {
    await assertHealthDataConsent(tx);
    const [version] = await versions(tx, sql`id = ${id}`, true, 1);
    if (version === undefined) throw new ProblemException('not_found');
    return version;
  }
}
