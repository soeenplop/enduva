import { Controller, Get, Header } from '@nestjs/common';
import type { HealthStatus } from '@enduva/contracts';

import { Public } from '../auth/auth.guard.js';
import { type AppliedMigration, HealthService } from './health.service.js';

@Controller('health')
export class HealthController {
  // Constructor injection without @Inject: resolved through the design:paramtypes metadata SWC emits.
  constructor(private readonly health: HealthService) {}

  /** Liveness. Public, like readiness; new handlers here need a token unless marked too. */
  @Public()
  @Get()
  @Header('Cache-Control', 'no-store')
  live(): HealthStatus {
    return this.health.live();
  }

  /** Readiness: the database is reachable. 503 problem `database_unavailable` otherwise. */
  @Public()
  @Get('ready')
  @Header('Cache-Control', 'no-store')
  ready(): Promise<HealthStatus> {
    return this.health.ready();
  }

  /**
   * The applied migration history, for the deploy pipeline's baseline (ADR-0010 → Reading the baseline). Not part of
   * the client API (no OpenAPI entry). 503 problem `database_unavailable` if the database can't be read.
   */
  @Public()
  @Get('migrations')
  @Header('Cache-Control', 'no-store')
  async migrations(): Promise<{ applied: readonly AppliedMigration[] }> {
    return { applied: await this.health.migrations() };
  }
}
