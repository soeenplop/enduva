import { type DynamicModule, Module } from '@nestjs/common';

import type { Env } from '../config/env.js';
import { supabaseStorage } from '../storage/storage.js';
import { DataExportController, STORAGE } from './data-export.controller.js';

@Module({})
export class DataExportModule {
  static register(env: Env): DynamicModule {
    const storage =
      env.SUPABASE_URL === undefined || env.SUPABASE_SECRET_KEY === undefined
        ? undefined
        : supabaseStorage(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY);
    return {
      module: DataExportModule,
      controllers: [DataExportController],
      providers: [{ provide: STORAGE, useValue: storage }],
    };
  }
}
