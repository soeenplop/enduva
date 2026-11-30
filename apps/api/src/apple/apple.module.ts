import { type DynamicModule, Module } from '@nestjs/common';

import type { Env } from '../config/env.js';
import { APPLE_CLIENTS, APPLE_CONFIG, AppleController, appleClients } from './apple.controller.js';
import { appleConfig } from './apple-config.js';

@Module({})
export class AppleModule {
  static register(env: Env): DynamicModule {
    return {
      module: AppleModule,
      controllers: [AppleController],
      providers: [
        { provide: APPLE_CONFIG, useValue: appleConfig(env) },
        { provide: APPLE_CLIENTS, useValue: appleClients(env) },
      ],
    };
  }
}
