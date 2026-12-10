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
/** Hevy sends `{"workoutId": …}`; larger bodies get `413` before the throttle (`configureApp`). */
export const HEVY_WEBHOOK_MAX_BYTES = 1024;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BEARER = /^(?:Bearer\s+)?(\S{1,200})$/i;

/**
 * Hevy's webhook (#293): Hevy calls it when the user logs a workout, with the Authorization value the user entered in
 * Hevy. One statement checks the token's hash and queues the connection's `hevy-sync` job (one waiting job per
 * generation, so repeated calls add nothing) and Hevy gets `200` at once, well within its 5 seconds. The body (the
 * workout id) is ignored: the job asks Hevy what changed. An unknown webhook or a wrong token is the same `401`; after its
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
    const matched = await withPublicApiTx(this.db, async (tx) => {
      const { rows } = await tx.execute<{ matched: boolean }>(
        sql`select app.queue_hevy_webhook_sync(${webhookId}::uuid, ${webhookTokenHash(token)}) as matched`,
      );
      return rows[0]?.matched === true;
    });
    if (!matched) throw new ProblemException('unauthorized');
  }
}
