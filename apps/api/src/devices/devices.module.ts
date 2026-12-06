import { type DynamicModule, Module } from '@nestjs/common';

import type { Env } from '../config/env.js';
import { DevicesController, SESSION_MINTER } from './devices.controller.js';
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
      providers: [{ provide: SESSION_MINTER, useValue: minter }],
    };
  }
}
