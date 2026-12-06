import { Body, Controller, Header, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { seconds, Throttle } from '@nestjs/throttler';
import { type GeneratedProgram, RoutineGenerationRequest } from '@enduva/contracts';
import type { Database } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { assertHealthDataConsent, hasActiveConsent } from '../../consent/consent.js';
import { DATABASE } from '../../db/database.js';
import { type IdentifiedRequest, OwnTransactions, withRequestUser } from '../../db/request-transaction.js';
import { ProblemException } from '../../problem/problem.js';
import { aiEgressAllowed } from '../egress.js';
import { AI_FEATURES } from '../features.js';
import type { ModelRegistry } from '../models.js';
import { routineGenerationPrompt } from '../prompts/routine-generation.js';
import { type AiEgress, AiOutputInvalid, runPrompt } from '../run.js';
import { AI_DAILY_QUOTA, AI_MODELS } from '../tokens.js';
import { lockAiQuota, withinQuota } from '../usage.js';
import { generationInput, loadLibrary, programDrafts } from './routine-generation.js';

/** Generations per client IP and minute, on top of the per-user daily AI quota. */
const GENERATIONS_PER_MINUTE = 10;
/**
 * Generations in flight per API instance. Each holds a pooled connection for the model call (up to two minutes), so
 * this stays well below the pool size (`DATABASE_POOL_MAX`, 10 by default) and ordinary requests keep their room.
 */
export const MAX_CONCURRENT_GENERATIONS = 3;

/**
 * AI routine generation (task 2.11). Synchronous: the user waits for the program (one model call, at most one retry),
 * so the checks and the library read run in a short transaction first; the call then goes through the egress gate in
 * a transaction of its own, which takes the user's quota lock, re-checks the quota, account and consents right before
 * sending and records the usage (also of a failed run), so concurrent runs can't both take the last slot. One run per
 * user and `MAX_CONCURRENT_GENERATIONS` per instance; more are refused with `rate_limited` before anything is held.
 */
@Controller('ai/routine-generations')
export class RoutineGenerationController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AI_MODELS) private readonly models: ModelRegistry | undefined,
    @Inject(AI_DAILY_QUOTA) private readonly quota: number,
  ) {}

  /** The users with a generation in flight on this instance. */
  private readonly running = new Set<string>();

  @Post()
  @HttpCode(200)
  @OwnTransactions()
  @Throttle({ default: { limit: GENERATIONS_PER_MINUTE, ttl: seconds(60) } })
  @Header('Cache-Control', 'no-store')
  async generate(@Req() request: IdentifiedRequest, @Body() body: unknown): Promise<GeneratedProgram> {
    const { claims } = request;
    if (claims === undefined) throw new ProblemException('unauthorized');
    const parsed = RoutineGenerationRequest.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    if (this.models === undefined) throw new ProblemException('ai_unavailable');
    if (this.running.has(claims.sub) || this.running.size >= MAX_CONCURRENT_GENERATIONS)
      throw new ProblemException('rate_limited');
    this.running.add(claims.sub);
    try {
      return await this.run(claims, parsed.data, this.models);
    } finally {
      this.running.delete(claims.sub);
    }
  }

  private async run(
    claims: NonNullable<IdentifiedRequest['claims']>,
    choices: RoutineGenerationRequest,
    models: ModelRegistry,
  ): Promise<GeneratedProgram> {
    const { locale, library } = await withRequestUser(this.db, claims, async (tx) => {
      await assertHealthDataConsent(tx);
      if (!(await hasActiveConsent(tx, AI_FEATURES.routine_generation.purpose)))
        throw new ProblemException('ai_consent_required');
      if (!(await withinQuota(tx, this.quota))) throw new ProblemException('ai_quota_exceeded');
      const { rows } = await tx.execute<{ locale: 'de' | 'en' }>(
        sql`select locale from app.profiles where user_id = app.current_user_id()`,
      );
      return { locale: rows[0]?.locale ?? 'en', library: await loadLibrary(tx, choices.equipment) };
    });
    let outcome;
    try {
      // The API login can't act as the worker: the call egresses in a transaction of the request's user, which holds
      // a pooled connection for the call's length (bounded by the runner's timeouts and the concurrency cap).
      const egress: AiEgress = (_userId, feature, fn) =>
        withRequestUser(this.db, claims, async (tx) => {
          // The quota lock comes before the gate's account and consent locks (it never waits on them).
          await lockAiQuota(tx);
          if (!(await withinQuota(tx, this.quota))) throw new ProblemException('ai_quota_exceeded');
          return (await aiEgressAllowed(tx, feature)) ? fn(tx) : undefined;
        });
      outcome = await runPrompt({ db: this.db, models, egress }, routineGenerationPrompt, {
        userId: claims.sub,
        input: generationInput(choices, library),
        locale,
      });
    } catch (error) {
      if (error instanceof AiOutputInvalid) throw new ProblemException('ai_output_invalid');
      throw error;
    }
    if (outcome.status === 'unavailable') throw new ProblemException('ai_unavailable');
    if (outcome.status === 'refused') throw new ProblemException('ai_consent_required');
    const program = programDrafts(outcome.output, choices, library);
    if (program === undefined) throw new ProblemException('ai_output_invalid');
    return { ...program, prompt: outcome.prompt, model: outcome.modelId };
  }
}
