import 'reflect-metadata';

import type { Provider, Type } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { DestinationStream } from 'pino';
import request from 'supertest';

import type { ModelRegistry } from '../src/ai/models.js';
import { AI_MODELS } from '../src/ai/tokens.js';
import { OFF_PRODUCTS, type OffProducts } from '../src/foods/off-api.js';
import { AppModule, configureApp } from '../src/app.module.js';
import { SESSION_CHECK, SUPABASE_AUTH } from '../src/auth/auth.guard.js';
import { SessionCheck } from '../src/auth/session-check.js';
import { SupabaseAuth } from '../src/auth/supabase-auth.js';
import { authSecretKey } from '../src/auth/auth.module.js';
import { type Env, loadEnv } from '../src/config/env.js';
import { SESSION_SECRET_KEY } from '../src/devices/session-secret.js';
import { STORAGE } from '../src/data-export/data-export.controller.js';
import type { Storage } from '../src/storage/storage.js';
import type { SyncEntity } from '../src/sync/entity.js';
import { localAuth } from './local-supabase.js';

/** Nothing listens on port 1: the pool fails fast, as with a database that is down. */
export const UNREACHABLE_DATABASE_URL = 'postgresql://enduva_api_login:unused@127.0.0.1:1/postgres';

/** No Auth server there either: token checks fail with `auth_unavailable` unless a test provides its own keys. */
export const UNREACHABLE_ISSUER = 'http://127.0.0.1:1/auth/v1';

/**
 * The API's environment for a test. Pointed at the local Auth server (`AUTH_ISSUER` of `localAuth()`), it also gets
 * that server's secret key for the session check (ADR-0010), unless the test sets one itself.
 */
export function testEnv(overrides: Readonly<Record<string, string>> = {}): Env {
  const local = overrides['AUTH_ISSUER'] === undefined ? undefined : localAuth();
  const authKey =
    local !== undefined && local.issuer === overrides['AUTH_ISSUER'] && overrides['SUPABASE_SECRET_KEY'] === undefined
      ? { AUTH_SECRET_KEY: local.secretKey }
      : {};
  return loadEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: UNREACHABLE_DATABASE_URL,
    AUTH_ISSUER: UNREACHABLE_ISSUER,
    ...authKey,
    ...overrides,
  });
}

export interface TestAppOptions {
  readonly logDestination?: DestinationStream;
  /** Extra controllers and providers, e.g. a stand-in for the 0.8b auth guard. */
  readonly controllers?: Type[];
  readonly providers?: Provider[];
  readonly syncEntities?: readonly SyncEntity[];
  /** Replaces the AI models the env would configure (recorded fixtures). */
  readonly models?: ModelRegistry;
  /** Replaces the Open Food Facts product API (barcode lookup). */
  readonly offProducts?: OffProducts;
  /** Replaces the Supabase Storage client the env would configure. */
  readonly storage?: Storage;
  /**
   * How long the session check uses a positive Auth answer (ADR-0010 → Session check). 0 by default, so a sign-out or
   * ban at Auth refuses the very next request; the cache itself is covered by test/session-check.test.ts.
   */
  readonly sessionCheckTtlMs?: number;
  /** The key Watch session refresh tokens are stored with (`APPLE_TOKEN_ENCRYPTION_KEY` otherwise). */
  readonly sessionSecretKey?: Buffer;
  /** Wraps the Supabase Auth client the env configures, e.g. to make one of its calls fail. */
  readonly wrapAuth?: (auth: SupabaseAuth) => SupabaseAuth;
}

/** Boots the real AppModule, compiled by SWC through the Vitest preset, with the same HTTP setup as `main.ts`. */
export async function createTestApp(env: Env, options: TestAppOptions = {}): Promise<NestExpressApplication> {
  const {
    logDestination,
    controllers = [],
    providers = [],
    syncEntities,
    models,
    offProducts,
    storage,
    sessionCheckTtlMs = 0,
    sessionSecretKey,
    wrapAuth,
  } = options;
  const builder = Test.createTestingModule({
    imports: [
      AppModule.register(env, {
        ...(logDestination === undefined ? {} : { logDestination }),
        ...(syncEntities === undefined ? {} : { syncEntities }),
      }),
    ],
    controllers,
    providers,
  });
  if (models !== undefined) builder.overrideProvider(AI_MODELS).useValue(models);
  if (offProducts !== undefined) builder.overrideProvider(OFF_PRODUCTS).useValue(offProducts);
  if (storage !== undefined) builder.overrideProvider(STORAGE).useValue(storage);
  if (sessionSecretKey !== undefined) builder.overrideProvider(SESSION_SECRET_KEY).useValue(sessionSecretKey);
  if (wrapAuth !== undefined) {
    const key = authSecretKey(env);
    if (key === undefined) throw new Error('wrapAuth needs an Auth secret key in the env');
    builder.overrideProvider(SUPABASE_AUTH).useValue(wrapAuth(new SupabaseAuth(env.AUTH_ISSUER, key)));
  }
  builder.overrideProvider(SESSION_CHECK).useFactory({
    factory: (auth: SupabaseAuth | undefined) => new SessionCheck(auth, { ttlMs: sessionCheckTtlMs }),
    inject: [SUPABASE_AUTH],
  });
  const moduleRef = await builder.compile();
  const app = configureApp(moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true }), env);
  await app.init();
  return app;
}

export const http = (app: NestExpressApplication) => request(app.getHttpServer());

/** Collects log lines in memory. */
export function logCapture(): DestinationStream & {
  readonly lines: () => Record<string, unknown>[];
  text: () => string;
} {
  const chunks: string[] = [];
  return {
    write: (chunk: string) => void chunks.push(chunk),
    text: () => chunks.join(''),
    lines: () =>
      chunks
        .join('')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}
