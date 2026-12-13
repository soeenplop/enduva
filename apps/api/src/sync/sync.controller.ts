import { Body, Controller, Get, Header, Headers, HttpCode, Inject, Post, Query, Req } from '@nestjs/common';
import {
  parseSyncFeatures,
  SYNC_FEATURES_HEADER,
  SYNC_PULL_DEFAULT_LIMIT,
  SyncPullQuery,
  type SyncPullResponse,
  SyncPushRequest,
  type SyncPushResponse,
  SyncSnapshotQuery,
  type SyncSnapshotResponse,
} from '@enduva/contracts';
import type { Database, Transaction } from '@enduva/db';

import { DATABASE } from '../db/database.js';
import { type IdentifiedRequest, OwnTransactions, RequestTx, withRequestUser } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import { SyncRegistry } from './entity.js';
import { pull, snapshotPage } from './feed.js';
import { push } from './push.js';

const FEATURES = SYNC_FEATURES_HEADER.toLowerCase();

/** Offline sync of iPhone and Watch (ADR-0004): push outbox mutations, pull the change feed, resync from a snapshot. */
@Controller('sync')
export class SyncController {
  constructor(
    @Inject(SyncRegistry) private readonly registry: SyncRegistry,
    @Inject(DATABASE) private readonly db: Database,
  ) {}

  /** The entities as the requesting client syncs them (`X-Enduva-Sync-Features`). */
  private view(features: string | undefined): SyncRegistry {
    return this.registry.forFeatures(parseSyncFeatures(features));
  }

  @Post('push')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async push(
    @RequestTx() tx: Transaction,
    @Body() body: unknown,
    @Headers(FEATURES) features: string | undefined,
  ): Promise<SyncPushResponse> {
    const parsed = SyncPushRequest.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    return { results: await push(tx, this.view(features), parsed.data.mutations) };
  }

  @Get('pull')
  @Header('Cache-Control', 'no-store')
  async pull(
    @RequestTx() tx: Transaction,
    @Query() query: unknown,
    @Headers(FEATURES) features: string | undefined,
  ): Promise<SyncPullResponse> {
    const parsed = SyncPullQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    return pull(tx, this.view(features), parsed.data.cursor, parsed.data.limit ?? SYNC_PULL_DEFAULT_LIMIT);
  }

  /**
   * Its own `REPEATABLE READ` transaction instead of the request transaction (READ COMMITTED). Not `read only`: the
   * account check creates a missing profile on a user's first request.
   */
  @Get('snapshot')
  @OwnTransactions()
  @Header('Cache-Control', 'no-store')
  async snapshot(
    @Req() request: IdentifiedRequest,
    @Query() query: unknown,
    @Headers(FEATURES) features: string | undefined,
  ): Promise<SyncSnapshotResponse> {
    const { claims } = request;
    if (claims === undefined) throw new ProblemException('unauthorized');
    const parsed = SyncSnapshotQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    const { page, limit = SYNC_PULL_DEFAULT_LIMIT } = parsed.data;
    const registry = this.view(features);
    return withRequestUser(this.db, claims, (tx) => snapshotPage(tx, registry, page, limit), {
      isolationLevel: 'repeatable read',
    });
  }
}
