import { randomBytes } from 'node:crypto';

import { type DynamicModule, Module } from '@nestjs/common';

import type { Env } from '../config/env.js';
import { STORAGE } from '../data-export/data-export.controller.js';
import { supabaseStorage } from '../storage/storage.js';
import { CoachController } from './coach/coach.controller.js';
import { openAiModels } from './models.js';
import { DishTitlesController } from './nutrition/dish-titles.controller.js';
import { NutritionLabelScansController } from './nutrition/label-scans.controller.js';
import { AiRecognitionsController } from './nutrition/recognitions.controller.js';
import { mealPhotoUploadKey } from './nutrition/upload-token.js';
import { OverallAnalysisController } from './overall/analysis.controller.js';
import { GENERATION_SLOTS, GenerationSlots } from './request-egress.js';
import { AI_API_PUBLIC_URL, AI_DAILY_QUOTA, AI_MODELS, MEAL_PHOTO_UPLOAD_KEY } from './tokens.js';
import { ActivityAnalysisController } from './training/analysis.controller.js';
import { PlanGenerationController } from './training/plan-generation.controller.js';
import { RoutineGenerationController } from './training/routine-generation.controller.js';
import { WorkoutAnalysisController } from './training/workout-analysis.controller.js';

export { AI_DAILY_QUOTA, AI_MODELS } from './tokens.js';

/** Provider setup and model registry from the environment (02-architecture → AI architecture), and the AI routes. */
@Module({})
export class AiModule {
  static register(env: Env): DynamicModule {
    return {
      module: AiModule,
      global: true,
      controllers: [
        ActivityAnalysisController,
        WorkoutAnalysisController,
        OverallAnalysisController,
        RoutineGenerationController,
        PlanGenerationController,
        AiRecognitionsController,
        NutritionLabelScansController,
        DishTitlesController,
        CoachController,
      ],
      providers: [
        // Meal and nutrition label photos (task 3.8a, #472); not exported, so the other modules keep their own.
        {
          provide: STORAGE,
          useValue:
            env.SUPABASE_URL === undefined || env.SUPABASE_SECRET_KEY === undefined
              ? undefined
              : supabaseStorage(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY),
        },
        { provide: AI_MODELS, useValue: openAiModels(env) },
        // Shared by routine and plan generation and dish titles, one set per app instance.
        { provide: GENERATION_SLOTS, useFactory: () => new GenerationSlots() },
        { provide: AI_DAILY_QUOTA, useValue: env.AI_DAILY_QUOTA },
        { provide: AI_API_PUBLIC_URL, useValue: env.API_PUBLIC_URL },
        {
          provide: MEAL_PHOTO_UPLOAD_KEY,
          useValue:
            env.SUPABASE_SECRET_KEY === undefined ? randomBytes(32) : mealPhotoUploadKey(env.SUPABASE_SECRET_KEY),
        },
      ],
      exports: [AI_MODELS, AI_DAILY_QUOTA],
    };
  }
}
