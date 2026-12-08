// Versioned prompt templates (02-architecture → AI architecture). A prompt is identified by `id` and `version`; any
// change to its wording or its output schema is a new version, so a stored result (and its usage record) always
// names the exact prompt that produced it. Templates are tested against recorded fixtures (test/fixtures/ai).
import type * as z from 'zod';

import type { AiFeature } from '../features.js';

/** The user's language (`profiles.locale`); prompts carry it so the model answers in it (02-architecture → i18n). */
export type AiLocale = 'de' | 'en';

/** A picture sent with the prompt (the vision model's input), e.g. a meal photo. */
export interface PromptImage {
  readonly data: Uint8Array;
  /** `image/jpeg`, `image/png` or `image/webp`. */
  readonly mediaType: string;
}

export interface RenderedPrompt {
  readonly system: string;
  readonly prompt: string;
  readonly image?: PromptImage | undefined;
}

export interface Prompt<Input, Output> {
  /** Kebab-case, stable across versions. */
  readonly id: string;
  /** Positive integer, bumped on every change to `render` or `output`. */
  readonly version: number;
  readonly feature: AiFeature;
  /** Every response is validated against it (structured output). */
  readonly output: z.ZodType<Output>;
  /** Builds the messages from data-minimised input only (docs/privacy/ai-data-flows.md). */
  readonly render: (input: Input, locale: AiLocale) => RenderedPrompt;
}

/** `<id>@<version>`, as recorded with results and usage. */
export const promptRef = (prompt: Prompt<never, unknown>): string => `${prompt.id}@${prompt.version}`;

/** Defines a prompt, checking its id and version. */
export function definePrompt<Input, Output>(prompt: Prompt<Input, Output>): Prompt<Input, Output> {
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(prompt.id)) throw new TypeError(`Bad prompt id: ${prompt.id}`);
  if (!Number.isInteger(prompt.version) || prompt.version < 1)
    throw new TypeError(`Bad version of prompt ${prompt.id}: ${prompt.version}`);
  return prompt;
}
