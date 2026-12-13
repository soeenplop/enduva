import { type DynamicModule, Module } from '@nestjs/common';

import type { Env } from '../config/env.js';
import { DevicesController, SESSION_MINTER } from './devices.controller.js';
import { SESSION_SECRET_KEY } from './session-secret.js';
import { SessionMinter } from './session-minter.js';

/** Watch link codes, the Watch's own session and the device list (ADR-0005). Exchange needs the Auth secret key. */
@Module({})
export class DevicesModule {
  static register(env: Env): DynamicModule {
    const minter =
      env.SUPABASE_URL === undefined || env.SUPABASE_SECRET_KEY === undefined
        ? undefined
        : new SessionMinter(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY);
    return {
      module: DevicesModule,
      controllers: [DevicesController],
      providers: [
        { provide: SESSION_MINTER, useValue: minter },
        // The Watch sessions' refresh tokens are encrypted like Apple tokens (ADR-0010 → Ending sessions at Auth).
        { provide: SESSION_SECRET_KEY, useValue: env.APPLE_TOKEN_ENCRYPTION_KEY },
      ],
    };
  }
}
