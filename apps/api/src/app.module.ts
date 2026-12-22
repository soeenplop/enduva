import { SYNC_PUSH_MAX_BYTES } from '@enduva/contracts';
import { type DynamicModule, Module, VersioningType } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import express, { type RequestHandler } from 'express';
import { seconds, ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { Logger, LoggerModule } from 'nestjs-pino';
import type { DestinationStream } from 'pino';
import type { HttpLogger } from 'pino-http';

import { ActivitiesModule } from './activities/activities.module.js';
import { AdminModule } from './admin/admin.module.js';
import { AiModule } from './ai/ai.module.js';
import { mealPhotoUploadCors } from './ai/nutrition/upload-token.js';
import { AppleModule } from './apple/apple.module.js';
import { AuthModule } from './auth/auth.module.js';
import { BodyMetricsModule } from './body/body-metrics.controller.js';
import { clientIpTracker } from './client-ip.js';
import type { Env } from './config/env.js';
import { ConsentModule } from './consent/consent.module.js';
import { ContactModule } from './contact/contact.module.js';
import { contactCors } from './contact/cors.js';
import { DataExportModule } from './data-export/data-export.module.js';
import { DatabaseModule } from './db/database.module.js';
import { DevicesModule } from './devices/devices.module.js';
import { DiaryModule } from './diary/diary.module.js';
import { ExercisesModule } from './exercises/exercises.module.js';
import { FoodsModule } from './foods/foods.module.js';
import { StrengthModule } from './strength/strength.module.js';
import { HealthModule } from './health/health.module.js';
import { HEVY_WEBHOOK_MAX_BYTES } from './hevy/hevy-webhook.controller.js';
import { HevyModule } from './hevy/hevy.module.js';
import { createHttpLogger, loggerParams } from './logging/logging.js';
import { MeModule } from './me/me.module.js';
import { NutritionModule } from './nutrition/nutrition.controller.js';
import { PlansModule } from './plans/plans.controller.js';
import { ProblemFilter } from './problem/problem.filter.js';
import { SharesModule } from './shares/shares.module.js';
import { SummariesModule } from './summaries/summaries.controller.js';
import { openAiModels } from './ai/models.js';
import { type SyncEntity, syncEntities } from './sync/entity.js';
import { SyncModule } from './sync/sync.module.js';
import { TrainingLoadModule } from './training-load/training-load.controller.js';
import { Vo2maxModule } from './vo2max/vo2max.controller.js';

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
          getTracker: clientIpTracker(env.INTERNAL_CLIENT_IP_SECRET),
        }),
        DatabaseModule.register(env),
        // After the throttler, so its guard runs first and unauthenticated floods are limited before verification.
        AuthModule.register(env),
        HealthModule,
        MeModule,
        ConsentModule.register(env),
        AppleModule.register(env),
        DevicesModule.register(env),
        DataExportModule.register(env),
        SyncModule.register(
          options.syncEntities ??
            syncEntities(openAiModels(env) === undefined ? undefined : { quota: env.AI_DAILY_QUOTA }),
        ),
        ActivitiesModule.register(env),
        SharesModule,
        ExercisesModule,
        FoodsModule,
        StrengthModule,
        DiaryModule,
        HevyModule.register(env),
        SummariesModule,
        TrainingLoadModule,
        Vo2maxModule,
        BodyMetricsModule,
        NutritionModule,
        PlansModule,
        AiModule.register(env),
        ContactModule.register(env),
        AdminModule,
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
  // A sync push may carry a whole activity with its laps (ADR-0003 → Limits): a larger JSON limit for that route only,
  // ahead of Nest's default parser (100 KiB), which then leaves the parsed body alone. Wrapped, because Nest skips its
  // own parser if a middleware named `jsonParser` is registered anywhere.
  const pushParser = express.json({ limit: SYNC_PUSH_MAX_BYTES });
  const syncPushBody: RequestHandler = (request, response, next) => pushParser(request, response, next);
  app.use('/v1/sync/push', syncPushBody);
  // Hevy's webhook body (a workout id) is ignored: a small limit keeps parsing cheap ahead of the route's throttle.
  const hevyWebhookParser = express.json({ limit: HEVY_WEBHOOK_MAX_BYTES });
  const hevyWebhookBody: RequestHandler = (request, response, next) => hevyWebhookParser(request, response, next);
  app.use('/v1/integrations/hevy/webhook', hevyWebhookBody);
  app.use('/v1/contact', contactCors(env.CONTACT_ORIGINS));
  app.use('/v1/ai/nutrition/recognitions', mealPhotoUploadCors());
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
