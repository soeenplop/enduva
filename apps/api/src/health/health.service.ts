import { Inject, Injectable, Logger } from '@nestjs/common';
import type { HealthStatus } from '@enduva/contracts';
import type { Database } from '@enduva/db';
import type { PoolClient } from 'pg';

import { API_LOGIN } from '../config/env.js';
import { DATABASE } from '../db/database.js';
import { ProblemException } from '../problem/problem.js';

/** Bound of the readiness response, and of the readiness query (node-postgres `query_timeout`). */
export const READINESS_TIMEOUT_MS = 2_000;

interface Probe {
  readonly login: string | undefined;
  /** The schema `privacy_log` exists and the API's role may write to it. */
  readonly privacyLog: boolean;
}

const PROBE = `
  select current_user as login, exists (
    select from pg_class c
    where c.relname = 'events' and c.relnamespace = (select oid from pg_namespace where nspname = 'privacy_log')
      and has_any_column_privilege('enduva_api', c.oid, 'insert')) as privacy_log`;

/** One applied migration file, as the ledger `enduva_migrations.applied` holds it. */
export interface AppliedMigration {
  readonly version: string;
  readonly name: string;
  readonly sha256: string;
}

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** Liveness: the process serves requests. Touches nothing else, so a database outage doesn't restart it. */
  live(): HealthStatus {
    return { status: 'ok' };
  }

  /** The probe in flight. Concurrent readiness requests share it, so probes never pile up in the pool's queue. */
  private probe: Promise<Probe> | undefined;

  /**
   * Readiness: the database answers through the API's own pool, as `enduva_api_login`. The login is checked again
   * here because the env check only sees the URL: whatever node-postgres made of it, a pool logged in as
   * anything else is not ready. The privacy event log must be migrated too: without it, deletions and consent changes
   * fail. The query needs no table privilege.
   *
   * The response is bounded by `READINESS_TIMEOUT_MS`; the probe behind it is bounded by the database layer, so it
   * always ends and gives its client back: the pool's `connectionTimeoutMillis` ends a stalled checkout and the
   * query's `query_timeout` a stalled query, whose client is then destroyed rather than returned to the pool.
   */
  async ready(): Promise<HealthStatus> {
    this.probe ??= this.checkDatabase().finally(() => {
      this.probe = undefined;
    });
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('database ping timed out')), READINESS_TIMEOUT_MS);
    });
    let probe: Probe;
    try {
      probe = await Promise.race([this.probe, timeout]);
    } catch (error) {
      this.logger.warn({ err: error }, 'readiness check failed');
      throw new ProblemException('database_unavailable');
    } finally {
      clearTimeout(timer);
    }
    if (probe.login !== API_LOGIN) {
      // The name itself is not logged: it comes from the operator's URL.
      this.logger.error(`database login is not ${API_LOGIN}`);
      throw new ProblemException('database_unavailable');
    }
    if (!probe.privacyLog) {
      this.logger.error('the privacy event log is not migrated');
      throw new ProblemException('privacy_log_unavailable');
    }
    return { status: 'ok', privacyLog: 'enabled' };
  }

  /**
   * The applied migration history (ADR-0010 → Reading the baseline): the deploy pipeline verifies each candidate
   * against it. The migration files are public in the repository, so this tells nobody anything new. Read as
   * `enduva_api`, which may select exactly these columns.
   */
  async migrations(): Promise<readonly AppliedMigration[]> {
    let client: PoolClient;
    try {
      client = await this.db.$client.connect();
    } catch (error) {
      this.logger.warn({ err: error }, 'reading the migration history failed');
      throw new ProblemException('database_unavailable');
    }
    const onError = (): void => {};
    client.on('error', onError);
    let failed = false;
    try {
      await client.query('begin read only');
      await client.query('set local role enduva_api');
      const { rows } = await client.query<AppliedMigration>(
        'select version, name, sha256 from enduva_migrations.applied order by version',
      );
      await client.query('commit');
      return rows.map(({ version, name, sha256 }) => ({ version, name, sha256 }));
    } catch (error) {
      failed = true;
      this.logger.warn({ err: error }, 'reading the migration history failed');
      throw new ProblemException('database_unavailable');
    } finally {
      client.off('error', onError);
      client.release(failed);
    }
  }

  private async checkDatabase(): Promise<Probe> {
    const client = await this.db.$client.connect();
    // A connection error while the client is checked out must not crash the process; the query then fails too.
    const onError = (): void => {};
    client.on('error', onError);
    let failed = false;
    try {
      // `query_timeout` per query is supported by node-postgres but missing from @types/pg's QueryConfig.
      const query = { text: PROBE, query_timeout: READINESS_TIMEOUT_MS };
      const { rows } = await client.query<{ login: string; privacy_log: boolean }>(query);
      return { login: rows[0]?.login, privacyLog: rows[0]?.privacy_log === true };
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
