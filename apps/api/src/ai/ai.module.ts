import { type DynamicModule, Module } from '@nestjs/common';

import type { Env } from '../config/env.js';
import { openAiModels } from './models.js';

/** Injection token of the `ModelRegistry` (`undefined` when AI is not configured). */
export const AI_MODELS = Symbol('enduva.ai-models');

/** Provider setup and model registry from the environment (02-architecture → AI architecture). */
@Module({})
export class AiModule {
  static register(env: Env): DynamicModule {
    return {
      module: AiModule,
      global: true,
      providers: [{ provide: AI_MODELS, useValue: openAiModels(env) }],
      exports: [AI_MODELS],
    };
  }
}
