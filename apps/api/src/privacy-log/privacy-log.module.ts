import { type DynamicModule, Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';

import type { Env } from '../config/env.js';
import { ProblemException } from '../problem/problem.js';
import { type PrivacyEvent, type PrivacyLog, postgresPrivacyLog } from './log.js';

export const PRIVACY_LOG = Symbol('enduva.privacy-log');

/**
 * Writes the event to the privacy event log (ADR-0007) and waits until it is durable. Call it before the change it
 * records, inside the request: if the log isn't configured or can't be reached, the request fails with `503
 * privacy_log_unavailable` and changes nothing.
 */
export async function recordPrivacyEvent(log: PrivacyLog | undefined, event: PrivacyEvent, id?: string): Promise<void> {
  if (log === undefined) throw new ProblemException('privacy_log_unavailable');
  try {
    await log.append(event, id);
  } catch {
    throw new ProblemException('privacy_log_unavailable');
  }
}

/** The privacy event log for every controller; `undefined` without `PRIVACY_LOG_DATABASE_URL`. */
@Global()
@Module({})
export class PrivacyLogModule implements OnApplicationShutdown {
  constructor(@Inject(PRIVACY_LOG) private readonly log: PrivacyLog | undefined) {}

  static register(env: Env): DynamicModule {
    const log =
      env.PRIVACY_LOG_DATABASE_URL === undefined ? undefined : postgresPrivacyLog(env.PRIVACY_LOG_DATABASE_URL);
    return {
      module: PrivacyLogModule,
      providers: [{ provide: PRIVACY_LOG, useValue: log }],
      exports: [PRIVACY_LOG],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.log?.close();
  }
}
