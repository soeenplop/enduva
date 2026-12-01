// A prompt for the AI foundation's tests only; real prompts live in src/ai/prompts.
import * as z from 'zod';

import { definePrompt } from '../src/ai/prompts/prompt.js';

export const testSummaryPrompt = definePrompt({
  id: 'test-summary',
  version: 1,
  feature: 'activity_analysis',
  output: z.object({ summary: z.string().min(1) }),
  render: (input: { readonly distanceKm: number }, locale) => ({
    system:
      locale === 'de'
        ? 'Fasse die Einheit in einem Satz auf Deutsch zusammen.'
        : 'Summarise the session in one sentence in English.',
    prompt: JSON.stringify(input),
  }),
});
