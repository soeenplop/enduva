import { type DynamicModule, Global, Inject, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import type { Transaction } from '@enduva/db';

import type { Env } from '../config/env.js';
import { ProblemException } from '../problem/problem.js';
import { PrivacyLogUnboundError, requireBinding } from './binding.js';
import {
  type PrivacyEvent,
  type PrivacyLog,
  PrivacyLogMismatchError,
  PrivacyLogUnprovisionedError,
  postgresPrivacyLog,
} from './log.js';

export const PRIVACY_LOG = Symbol('enduva.privacy-log');

/** `PRIVACY_LOG_ENABLED=false` (ADR-0007 → Modes): privacy changes proceed without being logged. */
export const PRIVACY_LOG_DISABLED = 'disabled';

/** What `PRIVACY_LOG` provides: the log, `undefined` (enabled but not configured: writes refused) or disabled. */
export type PrivacyLogProvider = PrivacyLog | undefined | typeof PRIVACY_LOG_DISABLED;

const logger = new Logger('PrivacyLog');

/**
 * Writes the event to the privacy event log (ADR-0007) and waits until it is durable. Call it inside the request
 * transaction `tx`, before the change it records: if the log isn't configured, can't be reached, the database isn't
 * bound to a log yet, or the connection reaches another log than the bound one (a lost and recreated volume), the
 * request fails with `503 privacy_log_unavailable` and
 * changes nothing.
 */
export async function recordPrivacyEvent(
  log: PrivacyLogProvider,
  tx: Transaction,
  event: PrivacyEvent,
  id?: string,
): Promise<void> {
  // Disabled mode: nothing is logged, and the change proceeds.
  if (log === PRIVACY_LOG_DISABLED) return;
  if (log === undefined) throw new ProblemException('privacy_log_unavailable');
  try {
    // Only to the log this database is bound to, checked on the connection that writes.
    await log.append(event, id, await requireBinding(tx));
  } catch (error) {
    if (
      error instanceof PrivacyLogMismatchError ||
      error instanceof PrivacyLogUnprovisionedError ||
      error instanceof PrivacyLogUnboundError
    )
      logger.error(`${error.name}: ${error.message}`);
    throw new ProblemException('privacy_log_unavailable');
  }
}

/**
 * The privacy event log for every controller: the log, `undefined` without `PRIVACY_LOG_DATABASE_URL` (writes are
 * refused), or `PRIVACY_LOG_DISABLED` with `PRIVACY_LOG_ENABLED=false` (no connection is ever made).
 */
@Global()
@Module({})
export class PrivacyLogModule implements OnApplicationShutdown {
  constructor(@Inject(PRIVACY_LOG) private readonly log: PrivacyLogProvider) {}

  static register(env: Env): DynamicModule {
    const log: PrivacyLogProvider = !env.PRIVACY_LOG_ENABLED
      ? PRIVACY_LOG_DISABLED
      : env.PRIVACY_LOG_DATABASE_URL === undefined
        ? undefined
        : postgresPrivacyLog(env.PRIVACY_LOG_DATABASE_URL);
    return {
      module: PrivacyLogModule,
      providers: [{ provide: PRIVACY_LOG, useValue: log }],
      exports: [PRIVACY_LOG],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    if (typeof this.log === 'object') await this.log.close();
  }
}
