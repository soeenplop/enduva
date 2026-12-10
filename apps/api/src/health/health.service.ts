import { Inject, Injectable, Logger } from '@nestjs/common';
import type { HealthStatus } from '@enduva/contracts';
import type { Database } from '@enduva/db';

import { API_LOGIN, FOOD_CATALOG_ROLE } from '../config/env.js';
import { DATABASE } from '../db/database.js';
import { FOOD_CATALOG_DATABASE } from '../foods/catalog-database.js';
import { PrivacyLogMismatchError, PrivacyLogUnboundError } from '../privacy-log/binding.js';
import { PRIVACY_LOG, PRIVACY_LOG_DISABLED, type PrivacyLogProvider } from '../privacy-log/privacy-log.module.js';
import { ProblemException } from '../problem/problem.js';

/** Bound of the readiness response, and of the readiness query (node-postgres `query_timeout`). */
export const READINESS_TIMEOUT_MS = 2_000;

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(FOOD_CATALOG_DATABASE) private readonly catalog: Database | undefined,
    @Inject(PRIVACY_LOG) private readonly privacyLog: PrivacyLogProvider,
  ) {}

  /** Liveness: the process serves requests. Touches nothing else, so a database outage doesn't restart it. */
  live(): HealthStatus {
    return { status: 'ok' };
  }

  /** The probe in flight. Concurrent readiness requests share it, so probes never pile up in the pool's queue. */
  private probe: Promise<unknown> | undefined;

  /**
   * Readiness: the database answers through the API's own pool, as `enduva_api_login`. The login is checked again
   * here because the env check only sees the URL: whatever node-postgres or the pooler made of it, a pool logged in
   * as anything else is not ready. `current_user` needs no table privilege.
   *
   * The response is bounded by `READINESS_TIMEOUT_MS`; the probe behind it is bounded by the database layer, so it
   * always ends and gives its client back: the pool's `connectionTimeoutMillis` ends a stalled checkout and the
   * query's `query_timeout` a stalled query, whose client is then destroyed rather than returned to the pool.
   */
  async ready(): Promise<HealthStatus> {
    this.probe ??= this.checkDatabases().finally(() => {
      this.probe = undefined;
    });
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('database ping timed out')), READINESS_TIMEOUT_MS);
    });
    let login: unknown;
    try {
      login = await Promise.race([this.probe, timeout]);
    } catch (error) {
      this.logger.warn({ err: error }, 'readiness check failed');
      throw new ProblemException('database_unavailable');
    } finally {
      clearTimeout(timer);
    }
    if (login !== API_LOGIN) {
      // The name itself is not logged: it comes from the operator's URL.
      this.logger.error(`database login is not ${API_LOGIN}`);
      throw new ProblemException('database_unavailable');
    }
    let privacyLog: NonNullable<HealthStatus['privacyLog']>;
    try {
      privacyLog = await this.withTimeout(this.privacyLogState());
    } catch (error) {
      // Enabled but unusable (unreachable, unprovisioned, unbound or another log): privacy writes would answer 503,
      // so the API isn't ready either, whatever the deployment around it did (ADR-0007 → Modes).
      this.logger.warn({ err: error }, 'privacy event log not usable');
      throw new ProblemException('privacy_log_unavailable');
    }
    return { status: 'ok', privacyLog };
  }

  private async withTimeout<T>(work: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('privacy event log check timed out')), READINESS_TIMEOUT_MS);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * `disabled` (`PRIVACY_LOG_ENABLED=false`), `unconfigured` (enabled without a URL, which the env check allows outside
   * production only), or `enabled` once the log answers, is provisioned and is the one this database is bound to;
   * rejects otherwise.
   */
  private async privacyLogState(): Promise<NonNullable<HealthStatus['privacyLog']>> {
    if (this.privacyLog === PRIVACY_LOG_DISABLED) return 'disabled';
    if (this.privacyLog === undefined) return 'unconfigured';
    const [bound, instance] = await Promise.all([this.boundLog(), this.privacyLog.instanceId()]);
    if (bound === undefined) throw new PrivacyLogUnboundError();
    if (bound !== instance) throw new PrivacyLogMismatchError();
    return 'enabled';
  }

  /** The bound log identity (app.privacy_log_binding), read as the API role in a transaction of its own. */
  private async boundLog(): Promise<string | undefined> {
    const client = await this.db.$client.connect();
    const onError = (): void => {};
    client.on('error', onError);
    let failed = false;
    try {
      await client.query('begin');
      await client.query(`select set_config('role', 'enduva_api', true)`);
      const { rows } = await client.query<{ log_instance: string }>('select log_instance from app.privacy_log_binding');
      await client.query('commit');
      return rows[0]?.log_instance;
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      client.off('error', onError);
      client.release(failed);
    }
  }

  private async checkDatabases(): Promise<unknown> {
    const login = await this.currentLogin();
    if (login === API_LOGIN) await this.checkCatalog();
    return login;
  }

  private async checkCatalog(): Promise<void> {
    if (this.catalog === undefined) return;
    const query = {
      text: `select current_user as login, (select search_compact from app.off_translations limit 1)`,
      query_timeout: READINESS_TIMEOUT_MS,
    };
    try {
      const { rows } = await this.catalog.$client.query<{ login: string }>(query);
      if (rows[0]?.login === FOOD_CATALOG_ROLE) return;
    } catch {
      // Connection error details can quote credentials.
    }
    throw new Error('dedicated food catalog unavailable');
  }

  private async currentLogin(): Promise<unknown> {
    const client = await this.db.$client.connect();
    // A connection error while the client is checked out must not crash the process; the query then fails too.
    const onError = (): void => {};
    client.on('error', onError);
    let failed = false;
    try {
      // `query_timeout` per query is supported by node-postgres but missing from @types/pg's QueryConfig.
      const query = { text: 'select current_user as login', query_timeout: READINESS_TIMEOUT_MS };
      const result = await client.query<{ login: string }>(query);
      return result.rows[0]?.login;
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      client.off('error', onError);
      // A failed or timed-out client may still have the query running: destroy it instead of reusing it.
      client.release(failed);
    }
  }
}
