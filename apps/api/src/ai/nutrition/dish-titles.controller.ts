import { Body, Controller, Header, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { seconds, Throttle } from '@nestjs/throttler';
import { DishTitleRequest, type DishTitleSuggestion } from '@enduva/contracts';
import type { Database, Transaction } from '@enduva/db';
import { fallbackDishTitle } from '@enduva/domain';
import { sql } from 'drizzle-orm';

import { hasActiveConsent } from '../../consent/consent.js';
import { DATABASE } from '../../db/database.js';
import { type IdentifiedRequest, OwnTransactions, withRequestUser } from '../../db/request-transaction.js';
import { ProblemException } from '../../problem/problem.js';
import { AI_FEATURES } from '../features.js';
import type { ModelRegistry } from '../models.js';
import { cleanDishTitle, dishTitlePrompt } from '../prompts/dish-title.js';
import { GENERATION_SLOTS, type GenerationSlots, requestAiDeps } from '../request-egress.js';
import { runPrompt } from '../run.js';
import { AI_DAILY_QUOTA, AI_MODELS } from '../tokens.js';
import { withinQuota } from '../usage.js';

/** Suggestions per client IP and minute, on top of the per-user daily AI quota. */
const SUGGESTIONS_PER_MINUTE = 10;

type Claims = NonNullable<IdentifiedRequest['claims']>;

/**
 * Dish title suggestions (#675): a name for logged foods combined into a dish. Synchronous and short (the fast model,
 * at most one retry), through the egress gate like routine generation (`requestEgress`: quota lock, quota, account and
 * consents re-checked right before sending, usage recorded). It never fails for want of AI: without the consents,
 * quota or a configured provider, while the user's generation slot is taken, or when the model gives no usable
 * answer, it answers with a plain title from the first food names (`source: fallback`). Nothing is stored.
 */
@Controller('ai/nutrition/dish-titles')
export class DishTitlesController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AI_MODELS) private readonly models: ModelRegistry | undefined,
    @Inject(AI_DAILY_QUOTA) private readonly quota: number,
    @Inject(GENERATION_SLOTS) private readonly slots: GenerationSlots,
  ) {}

  @Post()
  @HttpCode(200)
  @OwnTransactions()
  @Throttle({ default: { limit: SUGGESTIONS_PER_MINUTE, ttl: seconds(60) } })
  @Header('Cache-Control', 'no-store')
  async suggest(@Req() request: IdentifiedRequest, @Body() body: unknown): Promise<DishTitleSuggestion> {
    const { claims } = request;
    if (claims === undefined) throw new ProblemException('unauthorized');
    const parsed = DishTitleRequest.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    const { names } = parsed.data;
    const fallback: DishTitleSuggestion = { title: fallbackDishTitle(names), source: 'fallback' };
    const models = this.models;
    if (models === undefined) return fallback;
    const locale = await withRequestUser(this.db, claims, (tx) => this.callableLocale(tx));
    if (locale === undefined) return fallback;
    try {
      const title = await this.slots.run(claims.sub, () => this.run(claims, names, locale, models));
      return title === undefined ? fallback : { title, source: 'ai' };
    } catch {
      // Over quota, busy, refused or failed: the user still gets a name to edit.
      return fallback;
    }
  }

  private async run(
    claims: Claims,
    names: readonly string[],
    locale: 'de' | 'en',
    models: ModelRegistry,
  ): Promise<string | undefined> {
    const outcome = await runPrompt(requestAiDeps(this.db, claims, this.quota, models), dishTitlePrompt, {
      userId: claims.sub,
      input: { names },
      locale,
      accept: (output) => cleanDishTitle(output) !== undefined,
    });
    return outcome.status === 'done' ? cleanDishTitle(outcome.output) : undefined;
  }

  /** The user's language when both consents the egress needs are given and the quota has room; else undefined. */
  private async callableLocale(tx: Transaction): Promise<'de' | 'en' | undefined> {
    if (!(await hasActiveConsent(tx, 'health_data'))) return undefined;
    if (!(await hasActiveConsent(tx, AI_FEATURES.dish_title.purpose))) return undefined;
    if (!(await withinQuota(tx, this.quota))) return undefined;
    const { rows } = await tx.execute<{ locale: 'de' | 'en' }>(
      sql`select locale from app.profiles where user_id = app.current_user_id()`,
    );
    return rows[0]?.locale ?? 'en';
  }
}
