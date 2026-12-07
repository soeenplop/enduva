import { type DynamicModule, Module } from '@nestjs/common';

import type { Env } from '../config/env.js';
import { API_PUBLIC_URL, HEVY_CONFIG, HevyController } from './hevy.controller.js';
import { hevyConfig } from './hevy-config.js';

/** The Hevy sync's API side (#293): connecting and disconnecting. Off without `HEVY_KEY_ENCRYPTION_KEY`. */
@Module({})
export class HevyModule {
  static register(env: Env): DynamicModule {
    return {
      module: HevyModule,
      controllers: [HevyController],
      providers: [
        { provide: HEVY_CONFIG, useValue: hevyConfig(env) },
        { provide: API_PUBLIC_URL, useValue: env.API_PUBLIC_URL },
      ],
    };
  }
}
