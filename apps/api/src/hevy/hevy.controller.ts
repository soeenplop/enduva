import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Post, Put, Req } from '@nestjs/common';
import { HevyConnect, type HevyConnection, type HevyRoutineImport, type HevyStatus } from '@enduva/contracts';
import type { Database, Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { DATABASE } from '../db/database.js';
import { type IdentifiedRequest, OwnTransactions, RequestTx, withRequestUser } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import { HevyApi, HevyApiError } from './hevy-api.js';
import { decryptApiKey, encryptApiKey, type HevyConfig, newWebhookToken, webhookUrl } from './hevy-config.js';
import { fetchRoutines, fetchTemplates, importRoutines, unknownTemplates } from './routines.js';

export const HEVY_CONFIG = Symbol('enduva.hevy-config');
export const API_PUBLIC_URL = Symbol('enduva.api-public-url');

type Row = {
  readonly webhook_id: string;
  readonly imported_at: string | null;
  readonly synced_at: string | null;
  readonly sync_error: HevyStatus['syncError'];
  readonly consent: boolean;
};

const iso = (value: string | null) => (value === null ? null : new Date(value).toISOString());

/**
 * The Hevy connection (#293): the user's personal Hevy API key, encrypted at rest and never returned, and the webhook
 * token Hevy sends with its webhook (only its hash is kept). Connecting and disconnecting process no health data and
 * work without the consent; the sync itself waits for it (src/hevy/sync.ts).
 */
@Controller('integrations/hevy')
export class HevyController {
  constructor(
    @Inject(HEVY_CONFIG) private readonly config: HevyConfig | undefined,
    @Inject(API_PUBLIC_URL) private readonly apiPublicUrl: string,
    @Inject(DATABASE) private readonly db: Database,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async status(@RequestTx() tx: Transaction): Promise<HevyStatus> {
    return this.read(tx);
  }

  /**
   * Checks the session, then the key with Hevy, then stores it and a new webhook token and queues a sync. No database
   * connection is held while Hevy answers (`OwnTransactions`). Replaces an earlier key and token.
   */
  @Put()
  @OwnTransactions()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async connect(@Body() body: unknown, @Req() request: IdentifiedRequest): Promise<HevyConnection> {
    const claims = request.claims;
    if (claims === undefined) throw new ProblemException('unauthorized');
    const parsed = HevyConnect.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    const { config } = this;
    if (config === undefined) throw new ProblemException('hevy_unavailable');
    const { apiKey } = parsed.data;
    // A revoked session or an account being deleted gets its 401 before Enduva sends the key anywhere. The check runs
    // again before the write, for a revocation while Hevy answers.
    await withRequestUser(this.db, claims, () => Promise.resolve());
    try {
      await new HevyApi(config.apiUrl, apiKey).userId();
    } catch (error) {
      if (!(error instanceof HevyApiError)) throw error;
      throw new ProblemException(error.kind === 'invalid_key' ? 'hevy_key_invalid' : 'hevy_unavailable');
    }
    const ciphertext = encryptApiKey(config, claims.sub, apiKey);
    const webhook = newWebhookToken();
    return withRequestUser(this.db, claims, async (tx) => {
      // A new key starts afresh: a failure of the old one no longer applies.
      await tx.execute(
        sql`insert into app.hevy_connections (user_id, api_key_ciphertext, webhook_token_hash)
            values (app.current_user_id(), ${ciphertext}, ${webhook.hash})
            on conflict (user_id) do update set api_key_ciphertext = excluded.api_key_ciphertext,
              webhook_token_hash = excluded.webhook_token_hash, sync_error = null`,
      );
      await tx.execute(sql`select app.queue_hevy_sync()`);
      return { ...(await this.read(tx)), webhookAuthorization: webhook.authorization };
    });
  }

  /**
   * Imports the user's Hevy routines (#487). Everything Hevy has to answer comes first, with no database connection
   * held: every routine page, then the templates of exercises that map to nothing yet (found in a short read
   * transaction). Only then one write transaction locks the connection row, so imports of one user take turns and a
   * disconnect meanwhile stops the write, and writes without asking Hevy anything.
   */
  @Post('routines/import')
  @OwnTransactions()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async importRoutines(@Req() request: IdentifiedRequest): Promise<HevyRoutineImport> {
    const claims = request.claims;
    if (claims === undefined) throw new ProblemException('unauthorized');
    const { config } = this;
    if (config === undefined) throw new ProblemException('hevy_unavailable');
    const ciphertext = await withRequestUser(this.db, claims, (tx) => this.ciphertext(tx));
    const apiKey = decryptApiKey(config, claims.sub, ciphertext);
    if (apiKey === undefined) throw new ProblemException('hevy_key_invalid');
    const api = new HevyApi(config.apiUrl, apiKey);
    try {
      const routines = await fetchRoutines(api);
      const unknown = await withRequestUser(this.db, claims, (tx) => unknownTemplates(tx, routines));
      const templates = await fetchTemplates(api, unknown);
      return await withRequestUser(this.db, claims, async (tx) => {
        // The same key still: a disconnect or a new key meanwhile ends this import.
        if ((await this.ciphertext(tx, true)) !== ciphertext) throw new ProblemException('hevy_not_connected');
        return importRoutines(tx, templates, routines);
      });
    } catch (error) {
      if (!(error instanceof HevyApiError)) throw error;
      throw new ProblemException(error.kind === 'invalid_key' ? 'hevy_key_invalid' : 'hevy_unavailable');
    }
  }

  /** The stored key's ciphertext; `409 hevy_not_connected` without one. */
  private async ciphertext(tx: Transaction, lock = false): Promise<string> {
    const { rows } = await tx.execute<{ ciphertext: string }>(
      sql`select api_key_ciphertext as ciphertext from app.hevy_connections where user_id = app.current_user_id()
          ${lock ? sql`for update` : sql``}`,
    );
    const ciphertext = rows[0]?.ciphertext;
    if (ciphertext === undefined) throw new ProblemException('hevy_not_connected');
    return ciphertext;
  }

  /** Deletes the key and the webhook token; imported workouts stay. Idempotent. */
  @Delete()
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async disconnect(@RequestTx() tx: Transaction): Promise<void> {
    await tx.execute(sql`delete from app.hevy_connections where user_id = app.current_user_id()`);
  }

  private async read(tx: Transaction): Promise<HevyStatus> {
    const { rows } = await tx.execute<Row>(
      sql`select c.webhook_id, c.imported_at, c.synced_at, c.sync_error,
                 exists (select from app.consents s where s.user_id = c.user_id and s.purpose = 'health_data'
                           and s.revoked_at is null) as consent
          from app.hevy_connections c where c.user_id = app.current_user_id()`,
    );
    const row = rows[0];
    if (row === undefined)
      return {
        connected: false,
        importedAt: null,
        syncedAt: null,
        syncError: null,
        consentRequired: false,
        webhookUrl: null,
      };
    return {
      connected: true,
      importedAt: iso(row.imported_at),
      syncedAt: iso(row.synced_at),
      syncError: row.sync_error,
      consentRequired: !row.consent,
      webhookUrl: webhookUrl(this.apiPublicUrl, row.webhook_id),
    };
  }
}
