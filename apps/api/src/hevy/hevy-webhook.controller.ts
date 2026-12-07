import { timingSafeEqual } from 'node:crypto';

import { Controller, Header, Headers, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { seconds, Throttle } from '@nestjs/throttler';
import { type Database, withPublicApiTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { Public } from '../auth/auth.guard.js';
import { DATABASE } from '../db/database.js';
import { ProblemException } from '../problem/problem.js';
import { webhookTokenHash } from './hevy-config.js';

/**
 * Rate limit per client IP. Hevy sends every user's webhooks from its own servers, so this is generous: it only stops
 * a flood, and Hevy retries a refused call.
 */
export const HEVY_WEBHOOK_LIMIT = 600;
export const HEVY_WEBHOOK_WINDOW_SECONDS = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BEARER = /^(?:Bearer\s+)?(\S{1,200})$/i;

/**
 * Hevy's webhook (#293): Hevy calls it when the user logs a workout, with the Authorization value the user entered in
 * Hevy. The token's hash is compared in constant time; then the user's `hevy-sync` job is queued (one waiting job per
 * user, so repeated calls add nothing) and Hevy gets `200` at once, well within its 5 seconds. The body (the workout
 * id) is ignored: the job asks Hevy what changed. An unknown webhook or a wrong token is the same `401`; after its
 * retries Hevy removes the webhook, which is what a disconnected user wants.
 */
@Controller('integrations/hevy/webhook')
export class HevyWebhookController {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  @Public()
  @Post(':webhookId')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Throttle({ default: { limit: HEVY_WEBHOOK_LIMIT, ttl: seconds(HEVY_WEBHOOK_WINDOW_SECONDS) } })
  async receive(
    @Param('webhookId') webhookId: string,
    @Headers('authorization') authorization: string | undefined,
  ): Promise<void> {
    const token = BEARER.exec(authorization?.trim() ?? '')?.[1];
    if (!UUID.test(webhookId) || token === undefined) throw new ProblemException('unauthorized');
    const presented = Buffer.from(webhookTokenHash(token), 'hex');
    const queued = await withPublicApiTx(this.db, async (tx) => {
      const { rows } = await tx.execute<{ hash: string | null }>(
        sql`select app.hevy_webhook_token_hash(${webhookId}::uuid) as hash`,
      );
      const stored = Buffer.from(rows[0]?.hash ?? '', 'hex');
      if (stored.length !== presented.length || !timingSafeEqual(stored, presented)) return false;
      await tx.execute(sql`select app.queue_hevy_webhook_sync(${webhookId}::uuid)`);
      return true;
    });
    if (!queued) throw new ProblemException('unauthorized');
  }
}
