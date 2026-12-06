import { type DynamicModule, Module } from '@nestjs/common';

import type { Env } from '../config/env.js';
import { openAiModels } from './models.js';
import { AI_DAILY_QUOTA, AI_MODELS } from './tokens.js';
import { ActivityAnalysisController } from './training/analysis.controller.js';
import { RoutineGenerationController } from './training/routine-generation.controller.js';

export { AI_DAILY_QUOTA, AI_MODELS } from './tokens.js';

/** Provider setup and model registry from the environment (02-architecture → AI architecture), and the AI routes. */
@Module({})
export class AiModule {
  static register(env: Env): DynamicModule {
    return {
      module: AiModule,
      global: true,
      controllers: [ActivityAnalysisController, RoutineGenerationController],
      providers: [
        { provide: AI_MODELS, useValue: openAiModels(env) },
        { provide: AI_DAILY_QUOTA, useValue: env.AI_DAILY_QUOTA },
      ],
      exports: [AI_MODELS, AI_DAILY_QUOTA],
    };
  }
}
