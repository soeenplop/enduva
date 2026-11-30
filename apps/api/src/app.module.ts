import { type DynamicModule, Module, VersioningType } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { seconds, ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { Logger, LoggerModule } from 'nestjs-pino';
import type { DestinationStream } from 'pino';
import type { HttpLogger } from 'pino-http';

import { ActivitiesModule } from './activities/activities.module.js';
import { AppleModule } from './apple/apple.module.js';
import { AuthModule } from './auth/auth.module.js';
import type { Env } from './config/env.js';
import { ConsentModule } from './consent/consent.module.js';
import { DataExportModule } from './data-export/data-export.module.js';
import { DatabaseModule } from './db/database.module.js';
import { HealthModule } from './health/health.module.js';
import { createHttpLogger, loggerParams } from './logging/logging.js';
import { MeModule } from './me/me.module.js';
import { ProblemFilter } from './problem/problem.filter.js';
import { SYNC_ENTITIES, type SyncEntity } from './sync/entity.js';
import { SyncModule } from './sync/sync.module.js';

const HTTP_LOGGER = Symbol('enduva.http-logger');

export interface AppOptions {
  /** Where logs go instead of stdout (tests). */
  readonly logDestination?: DestinationStream;
  /** Synced entities instead of the production ones (tests). */
  readonly syncEntities?: readonly SyncEntity[];
}

@Module({})
export class AppModule {
  static register(env: Env, options: AppOptions = {}): DynamicModule {
    const http = createHttpLogger(env, options.logDestination);
    return {
      module: AppModule,
      imports: [
        LoggerModule.forRoot(loggerParams(http)),
        // One bucket per client IP and endpoint (the default key includes controller and handler). The guard runs after
        // body parsing and routing, so unmatched routes and rejected bodies are not counted.
        ThrottlerModule.forRoot({
          throttlers: [{ ttl: seconds(env.THROTTLE_TTL_SECONDS), limit: env.THROTTLE_LIMIT }],
        }),
        DatabaseModule.register(env),
        // After the throttler, so its guard runs first and unauthenticated floods are limited before verification.
        AuthModule.register(env),
        HealthModule,
        MeModule,
        ConsentModule,
        AppleModule.register(env),
        DataExportModule.register(env),
        SyncModule.register(options.syncEntities ?? SYNC_ENTITIES),
        ActivitiesModule.register(env),
      ],
      providers: [
        { provide: APP_FILTER, useClass: ProblemFilter },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: HTTP_LOGGER, useValue: http },
      ],
    };
  }
}

/** HTTP settings shared by `main.ts` and the e2e tests. */
export function configureApp(app: NestExpressApplication, env: Env): NestExpressApplication {
  // Before init, so it runs ahead of Nest's body parser and every response gets a request ID and a log line.
  app.use(app.get<HttpLogger>(HTTP_LOGGER));
  app.useLogger(app.get(Logger));
  // `/v1/…` through URI versioning rather than a global prefix, so unknown paths outside /v1 also get the
  // problem+json 404.
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  // Client IPs (throttling) come from X-Forwarded-For only if the connecting peer, and every hop Express walks back
  // through, is a configured proxy (proxy-addr). No proxies configured: the socket peer is the client.
  app.set('trust proxy', env.TRUST_PROXY.length === 0 ? false : [...env.TRUST_PROXY]);
  app.disable('x-powered-by');
  return app;
}
