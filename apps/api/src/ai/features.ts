// AI features (02-architecture → AI architecture). Each names the purpose-specific AI consent that its egress needs
// (on top of the health-data consent, see egress.ts) and the model role it runs on.
import type { ConsentPurpose } from '@enduva/contracts';

import type { AiModelRole } from './models.js';

/** The AI consents: every purpose but `health_data`. */
export type AiConsentPurpose = Exclude<ConsentPurpose, 'health_data'>;

interface AiFeatureConfig {
  readonly purpose: AiConsentPurpose;
  readonly model: AiModelRole;
}

/** Training features fall under the AI training/coach consent, food recognition and dish titles under the AI nutrition one. */
export const AI_FEATURES = {
  activity_analysis: { purpose: 'ai_coach', model: 'smart' },
  workout_analysis: { purpose: 'ai_coach', model: 'smart' },
  overall_analysis: { purpose: 'ai_coach', model: 'smart' },
  routine_generation: { purpose: 'ai_coach', model: 'smart' },
  plan_generation: { purpose: 'ai_coach', model: 'smart' },
  plan_adaptation: { purpose: 'ai_coach', model: 'smart' },
  coach_chat: { purpose: 'ai_coach', model: 'smart' },
  nutrition_recognition: { purpose: 'ai_nutrition', model: 'vision' },
  dish_title: { purpose: 'ai_nutrition', model: 'fast' },
} as const satisfies Record<string, AiFeatureConfig>;

export type AiFeature = keyof typeof AI_FEATURES;
