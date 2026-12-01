import { type DynamicModule, Module } from '@nestjs/common';

import type { Env } from '../config/env.js';
import { STORAGE } from '../data-export/data-export.controller.js';
import { supabaseStorage } from '../storage/storage.js';
import { ConsentController } from './consent.controller.js';

@Module({})
export class ConsentModule {
  /** With Storage, a withdrawal also removes the files of cancelled imports. */
  static register(env: Env): DynamicModule {
    const storage =
      env.SUPABASE_URL === undefined || env.SUPABASE_SECRET_KEY === undefined
        ? undefined
        : supabaseStorage(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY);
    return {
      module: ConsentModule,
      controllers: [ConsentController],
      providers: [{ provide: STORAGE, useValue: storage }],
    };
  }
}
