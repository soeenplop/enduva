import { type DynamicModule, Logger, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';

import type { Env } from '../config/env.js';
import { captureError } from '../error-tracking.js';
import { AuthGuard, SESSION_CHECK, SUPABASE_AUTH } from './auth.guard.js';
import { SessionCheck } from './session-check.js';
import { SupabaseAuth } from './supabase-auth.js';
import { remoteKeys, TokenVerifier } from './token-verifier.js';

/** The key the API calls Supabase Auth with: `AUTH_SECRET_KEY`, else the project's `SUPABASE_SECRET_KEY`. */
export const authSecretKey = (env: Env): string | undefined => env.AUTH_SECRET_KEY ?? env.SUPABASE_SECRET_KEY;

/**
 * Access-token verification against the Supabase JWKS, the cached session check at Supabase Auth (ADR-0010) and the
 * global guard (02-architecture → Authentication).
 */
@Module({})
export class AuthModule {
  static register(env: Env): DynamicModule {
    const key = authSecretKey(env);
    const auth = key === undefined ? undefined : new SupabaseAuth(env.AUTH_ISSUER, key);
    const logger = new Logger('SessionCheck');
    return {
      module: AuthModule,
      // The device exchange verifies the access token of the Watch session it mints (ADR-0005), and checks it at Auth.
      global: true,
      exports: [TokenVerifier, SESSION_CHECK, SUPABASE_AUTH],
      providers: [
        {
          provide: TokenVerifier,
          useFactory: () =>
            new TokenVerifier({
              issuer: env.AUTH_ISSUER,
              algorithm: env.AUTH_JWT_ALGORITHM,
              keys: remoteKeys(env.AUTH_ISSUER),
            }),
        },
        { provide: SUPABASE_AUTH, useValue: auth },
        {
          provide: SESSION_CHECK,
          useValue: new SessionCheck(auth, {
            ...(env.AUTH_USERS_CREATED_AFTER === undefined ? {} : { usersCreatedAfter: env.AUTH_USERS_CREATED_AFTER }),
            onUnavailable: () => logger.warn('Supabase Auth unavailable for the session check'),
            onUnexpected: (status) => {
              logger.error({ status }, 'unexpected Supabase Auth answer to the session check');
              captureError(new Error(`Unexpected Supabase Auth answer to the session check: ${status}`));
            },
          }),
        },
        { provide: APP_GUARD, useClass: AuthGuard },
      ],
    };
  }
}
