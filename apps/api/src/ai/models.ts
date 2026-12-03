// Model registry (02-architecture → AI architecture): the AI SDK `LanguageModel` behind each role. OpenAI is the
// provider (T17); the model IDs come from the environment, so no code change is needed to switch models.
import { createOpenAI } from '@ai-sdk/openai';
import type { LanguageModel } from 'ai';

export const AI_MODEL_ROLES = ['fast', 'smart', 'vision'] as const;
export type AiModelRole = (typeof AI_MODEL_ROLES)[number];

/** The model of each role. Tests pass recorded-fixture models instead of provider ones. */
export type ModelRegistry = Readonly<Record<AiModelRole, LanguageModel>>;

/** The AI part of the API and worker environments: all set, or none (AI then is unavailable). */
export interface AiEnv {
  readonly OPENAI_API_KEY?: string | undefined;
  readonly AI_MODEL_FAST?: string | undefined;
  readonly AI_MODEL_SMART?: string | undefined;
  readonly AI_MODEL_VISION?: string | undefined;
}

/** The OpenAI models the environment names, or `undefined` when AI is not configured. */
export function openAiModels(env: AiEnv): ModelRegistry | undefined {
  const { OPENAI_API_KEY: apiKey, AI_MODEL_FAST: fast, AI_MODEL_SMART: smart, AI_MODEL_VISION: vision } = env;
  if (apiKey === undefined || fast === undefined || smart === undefined || vision === undefined) return undefined;
  const openai = createOpenAI({ apiKey });
  return { fast: openai(fast), smart: openai(smart), vision: openai(vision) };
}
