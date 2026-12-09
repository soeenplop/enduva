import 'reflect-metadata';

import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RequestHandler } from 'express';

import { AppModule, configureApp } from './app.module.js';
import { type Env, InvalidEnvError, loadEnv } from './config/env.js';
import { initErrorTracking } from './error-tracking.js';

function envOrExit(): Env {
  try {
    return loadEnv(process.env);
  } catch (error) {
    if (!(error instanceof InvalidEnvError)) throw error;
    process.stderr.write(`${error.message}\n`);
    return process.exit(1);
  }
}

const env = envOrExit();
initErrorTracking({ dsn: env.GLITCHTIP_DSN, service: 'api', environment: env.NODE_ENV });
const app = await NestFactory.create<NestExpressApplication>(AppModule.register(env), { bufferLogs: true });
// Only the spawned browser-test API identifies itself on the readiness route.
const readinessToken = process.env['ENDUVA_E2E_READINESS_TOKEN'];
if (env.NODE_ENV === 'test' && readinessToken) {
  const identifyReadiness: RequestHandler = (_request, response, next) => {
    response.setHeader('X-Enduva-E2E-Readiness', readinessToken);
    next();
  };
  app.use('/v1/health/ready', identifyReadiness);
}
configureApp(app, env);
// SIGTERM/SIGINT close the app, which ends the database pool.
app.enableShutdownHooks();
await app.listen(env.PORT, env.HOST);
