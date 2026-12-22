import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { seconds, Throttle } from '@nestjs/throttler';
import { type CoachCard, CoachMessageRequest, type CoachThread } from '@enduva/contracts';
import type { Database, Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { assertHealthDataConsent, hasActiveConsent } from '../../consent/consent.js';
import { STORAGE } from '../../data-export/data-export.controller.js';
import { DATABASE } from '../../db/database.js';
import { type IdentifiedRequest, OwnTransactions, RequestTx } from '../../db/request-transaction.js';
import { ProblemException } from '../../problem/problem.js';
import type { Storage } from '../../storage/storage.js';
import { AI_FEATURES } from '../features.js';
import type { ModelRegistry } from '../models.js';
import { AI_DAILY_QUOTA, AI_MODELS } from '../tokens.js';
import { lockAiQuota } from '../usage.js';
import { undoChange } from './changes.js';
import { threadMessages } from './thread.js';
import type { Response } from 'express';
import { streamTurn } from './stream.js';
import { runCoachTurn } from './turn.js';

/** Messages per client IP and minute, on top of the per-user daily AI quota. */
const MESSAGES_PER_MINUTE = 10;
/**
 * Turns in flight per API instance. Each holds a pooled connection for its model calls (up to two minutes), so this
 * stays well below the pool size, like the routine generation's cap.
 */
export const MAX_CONCURRENT_TURNS = 3;

/**
 * The coach chat (#86, ADR-0011): the user's thread, a turn (their message and the coach's reply, with the cards of
 * its changes), undoing a change and deleting the history. Reading needs the health-data consent, since the thread
 * quotes diary data; deleting doesn't. One turn per user and `MAX_CONCURRENT_TURNS` per instance; more are refused
 * with `rate_limited` before anything is held.
 */
@Controller('ai/coach')
export class CoachController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AI_MODELS) private readonly models: ModelRegistry | undefined,
    @Inject(AI_DAILY_QUOTA) private readonly quota: number,
    @Inject(STORAGE) private readonly storage: Storage | undefined,
  ) {}

  /** The users with a turn in flight on this instance. */
  private readonly running = new Set<string>();

  @Get('messages')
  @Header('Cache-Control', 'no-store')
  async thread(@RequestTx() tx: Transaction, @Req() request: IdentifiedRequest): Promise<CoachThread> {
    // A recovery read must see the commit or rollback of the interrupted turn, even on another instance.
    if (request.headers['x-coach-recover'] === '1') await lockAiQuota(tx);
    await assertHealthDataConsent(tx);
    const availability =
      this.models === undefined
        ? 'not_configured'
        : (await hasActiveConsent(tx, AI_FEATURES.coach_chat.purpose))
          ? 'available'
          : 'ai_consent_required';
    return {
      availability,
      nutrition: await hasActiveConsent(tx, 'ai_nutrition'),
      messages: await threadMessages(tx),
    };
  }

  @Post('messages')
  @HttpCode(200)
  @OwnTransactions()
  @Throttle({ default: { limit: MESSAGES_PER_MINUTE, ttl: seconds(60) } })
  @Header('Cache-Control', 'no-store')
  async send(@Req() request: IdentifiedRequest, @Body() body: unknown, @Res() response: Response): Promise<void> {
    const { claims } = request;
    if (claims === undefined) throw new ProblemException('unauthorized');
    const parsed = CoachMessageRequest.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    if (this.models === undefined) throw new ProblemException('ai_unavailable');
    if (this.running.has(claims.sub) || this.running.size >= MAX_CONCURRENT_TURNS)
      throw new ProblemException('rate_limited');
    this.running.add(claims.sub);
    try {
      const deps = { db: this.db, models: this.models, quota: this.quota, storage: this.storage };
      if (request.headers.accept === 'text/event-stream') {
        await streamTurn(response, (report, signal) =>
          runCoachTurn({ ...deps, report, signal }, claims, parsed.data.text),
        );
      } else {
        response.status(200).json(await runCoachTurn(deps, claims, parsed.data.text));
      }
    } finally {
      this.running.delete(claims.sub);
    }
  }

  /**
   * Deletes the thread; the changes' rows cascade. What the coach wrote to the diary stays. Waits for a running turn
   * (it holds the quota lock and reads the history under it), so no reply built from the deleted history follows.
   */
  @Delete('messages')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async deleteThread(@RequestTx() tx: Transaction): Promise<void> {
    await lockAiQuota(tx);
    await tx.execute(sql`delete from app.coach_messages where user_id = app.current_user_id()`);
  }

  @Post('changes/:id/undo')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async undo(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<CoachCard> {
    return undoChange(tx, id, this.models === undefined ? undefined : this.quota);
  }
}
