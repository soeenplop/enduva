import { type DynamicModule, Module } from '@nestjs/common';

import type { Env } from '../config/env.js';
import { CONTACT_CONFIG, ContactController } from './contact.controller.js';
import { contactConfig } from './delivery.js';

@Module({})
export class ContactModule {
  static register(env: Env): DynamicModule {
    return {
      module: ContactModule,
      controllers: [ContactController],
      providers: [{ provide: CONTACT_CONFIG, useValue: contactConfig(env) }],
    };
  }
}
