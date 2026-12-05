import * as z from 'zod';

// AI features (02-architecture → AI architecture). The post-activity analysis (task 1.9) is written by the worker after
// ingest or on request, in the user's language.

export const activityAnalysisStatuses = ['none', 'pending', 'ready', 'failed', 'unavailable'] as const;

export const activityAnalysisUnavailableReasons = ['not_configured', 'ai_consent_required'] as const;

export const ActivityAnalysis = z
  .object({
    status: z.enum(activityAnalysisStatuses).meta({
      description:
        '`none`: never requested. `pending`: being written. `ready`: `text` is set. `failed`: the model gave no usable answer; regenerate to retry. `unavailable`: see `reason`',
    }),
    reason: z.enum(activityAnalysisUnavailableReasons).optional().meta({
      description:
        'Why it is `unavailable`: `not_configured` (AI is switched off on the server) or `ai_consent_required` (no active AI training/coach consent)',
    }),
    text: z.string().optional().meta({ description: 'The analysis, when `ready`. Plain text, not medical advice' }),
    locale: z.enum(['de', 'en']).optional().meta({ description: 'The language it was written in' }),
    prompt: z.string().optional().meta({ description: 'The prompt that wrote it, `<id>@<version>`' }),
    model: z.string().optional().meta({ description: 'The model that wrote it' }),
    requestedAt: z.iso.datetime({ offset: true }).optional(),
    completedAt: z.iso.datetime({ offset: true }).optional(),
  })
  .meta({ id: 'ActivityAnalysis' });
export type ActivityAnalysis = z.output<typeof ActivityAnalysis>;
