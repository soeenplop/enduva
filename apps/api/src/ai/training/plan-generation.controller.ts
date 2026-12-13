import { Body, Controller, Header, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { seconds, Throttle } from '@nestjs/throttler';
import { PlanGenerationRequest, type TrainingPlanDetail } from '@enduva/contracts';
import type { Database } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { assertHealthDataConsent, hasActiveConsent } from '../../consent/consent.js';
import { DATABASE } from '../../db/database.js';
import { type IdentifiedRequest, OwnTransactions, withRequestUser } from '../../db/request-transaction.js';
import { insertSessions, readPlans, readSessions } from '../../plans/read.js';
import { ProblemException } from '../../problem/problem.js';
import { AI_FEATURES } from '../features.js';
import type { ModelRegistry } from '../models.js';
import { planGenerationPrompt } from '../prompts/plan-generation.js';
import { GENERATION_SLOTS, type GenerationSlots, requestEgress } from '../request-egress.js';
import { AiOutputInvalid, runPrompt } from '../run.js';
import { AI_DAILY_QUOTA, AI_MODELS } from '../tokens.js';
import { withinQuota } from '../usage.js';
import { planGenerationInput, validPlanDraft } from './plan-generation.js';
import { GENERATIONS_PER_MINUTE } from './routine-generation.controller.js';

/**
 * AI plan generation (task 4.2, ADR-0009). Synchronous like routine generation: the checks run in a short
 * transaction, the model call goes through `requestEgress` (quota lock, quota, account and consents re-checked right
 * before sending, usage recorded also for a failed run), and a valid plan is saved in a transaction of its own. The
 * model's plan is validated on the server (`validPlanDraft`); an invalid one counts as invalid output, is generated
 * once more and then refused with `ai_output_invalid`, so nothing invalid is saved. Shares the generation slots.
 */
@Controller('ai/plan-generations')
export class PlanGenerationController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AI_MODELS) private readonly models: ModelRegistry | undefined,
    @Inject(AI_DAILY_QUOTA) private readonly quota: number,
    @Inject(GENERATION_SLOTS) private readonly slots: GenerationSlots,
  ) {}

  @Post()
  @HttpCode(201)
  @OwnTransactions()
  @Throttle({ default: { limit: GENERATIONS_PER_MINUTE, ttl: seconds(60) } })
  @Header('Cache-Control', 'no-store')
  async generate(@Req() request: IdentifiedRequest, @Body() body: unknown): Promise<TrainingPlanDetail> {
    const { claims } = request;
    if (claims === undefined) throw new ProblemException('unauthorized');
    const parsed = PlanGenerationRequest.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    if (this.models === undefined) throw new ProblemException('ai_unavailable');
    const models = this.models;
    return this.slots.run(claims.sub, () => this.run(claims, parsed.data, models));
  }

  private async run(
    claims: NonNullable<IdentifiedRequest['claims']>,
    choices: PlanGenerationRequest,
    models: ModelRegistry,
  ): Promise<TrainingPlanDetail> {
    const locale = await withRequestUser(this.db, claims, async (tx) => {
      await assertHealthDataConsent(tx);
      if (!(await hasActiveConsent(tx, AI_FEATURES.plan_generation.purpose)))
        throw new ProblemException('ai_consent_required');
      if (!(await withinQuota(tx, this.quota))) throw new ProblemException('ai_quota_exceeded');
      const { rows } = await tx.execute<{ locale: 'de' | 'en' }>(
        sql`select locale from app.profiles where user_id = app.current_user_id()`,
      );
      return rows[0]?.locale ?? 'en';
    });
    let outcome;
    try {
      outcome = await runPrompt(
        { db: this.db, models, egress: requestEgress(this.db, claims, this.quota) },
        planGenerationPrompt,
        {
          userId: claims.sub,
          input: planGenerationInput(choices),
          locale,
          accept: (output) => validPlanDraft(output, choices) !== undefined,
        },
      );
    } catch (error) {
      if (error instanceof AiOutputInvalid) throw new ProblemException('ai_output_invalid');
      throw error;
    }
    if (outcome.status === 'unavailable') throw new ProblemException('ai_unavailable');
    if (outcome.status === 'refused') throw new ProblemException('ai_consent_required');
    const draft = validPlanDraft(outcome.output, choices);
    if (draft === undefined) throw new ProblemException('ai_output_invalid');
    return withRequestUser(this.db, claims, async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(
        sql`insert into app.training_plans (user_id, name, goal, focus, source, start_date, end_date, ai_prompt, ai_model)
            values (app.current_user_id(), ${draft.name}, ${choices.goal}, ${choices.focus}, 'ai', ${choices.startDate},
                    ${draft.endDate}, ${outcome.prompt}, ${outcome.modelId.slice(0, 200)})
            returning id`,
      );
      const id = rows[0]!.id;
      await insertSessions(tx, id, draft.sessions);
      const [plan] = await readPlans(tx, sql`p.id = ${id}`);
      return { ...plan!, sessions: await readSessions(tx, sql`s.plan_id = ${id}`) };
    });
  }
}
