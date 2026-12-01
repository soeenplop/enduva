import { type DynamicModule, Module } from '@nestjs/common';

import type { Env } from '../config/env.js';
import { STORAGE } from '../data-export/data-export.controller.js';
import { supabaseStorage } from '../storage/storage.js';
import { ActivityImportsController } from '../activity-import/activity-imports.controller.js';
import { ActivitiesController } from './activities.controller.js';

@Module({})
export class ActivitiesModule {
  static register(env: Env): DynamicModule {
    const storage =
      env.SUPABASE_URL === undefined || env.SUPABASE_SECRET_KEY === undefined
        ? undefined
        : supabaseStorage(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY);
    return {
      module: ActivitiesModule,
      controllers: [ActivitiesController, ActivityImportsController],
      providers: [{ provide: STORAGE, useValue: storage }],
    };
  }
}
