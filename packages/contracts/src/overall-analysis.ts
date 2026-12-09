import * as z from 'zod';

// The overall AI analysis (#520): a holistic read of the user's current state across endurance, strength, training
// load, nutrition, medication and body, generated on demand by the worker in the user's language. Every generation is
// a new version; older ones stay readable.

export const overallAnalysisStatuses = ['pending', 'ready', 'failed'] as const;

/** The context blocks an analysis can be built from (see docs/privacy/ai-data-flows.md). */
export const overallAnalysisBlocks = [
  'trainingLoad',
  'loadBalance',
  'sports',
  'strength',
  'nutrition',
  'activeEnergy',
  'medication',
  'body',
  'weeklyVolume',
  'personalRecords',
] as const;

const Point = z.string().min(1);

export const OverallAnalysisOutput = z
  .object({
    assessment: z.string().min(1).meta({ description: 'The current state and the trends of the last weeks' }),
    risks: z.array(Point).meta({ description: 'Up to 4 risks; empty if there are none' }),
    focus: z.string().min(1).meta({ description: 'What to focus on in the next 1–2 weeks' }),
    training: z.array(Point).meta({ description: '2–4 training recommendations' }),
    nutrition: z.array(Point).meta({ description: 'Up to 3 nutrition recommendations; empty without nutrition data' }),
  })
  .meta({ id: 'OverallAnalysisOutput', description: 'Plain text, not medical advice' });
export type OverallAnalysisOutput = z.output<typeof OverallAnalysisOutput>;

export const OverallAnalysisWindow = z
  .object({
    from: z.iso.date().meta({
      description:
        'First local day of the eight-week trend window; some inputs reach further back (medication periods of the last 90 days, all-time personal records)',
    }),
    to: z.iso.date().meta({ description: 'Last local day of the data window (the day it was generated)' }),
    blocks: z.array(z.enum(overallAnalysisBlocks)).meta({ description: 'The context blocks that were sent' }),
    dropped: z
      .array(z.enum(overallAnalysisBlocks))
      .meta({ description: 'Blocks left out to keep the request within its size cap' }),
  })
  .meta({ id: 'OverallAnalysisWindow' });
export type OverallAnalysisWindow = z.output<typeof OverallAnalysisWindow>;

export const OverallAnalysis = z
  .object({
    id: z.uuid(),
    status: z.enum(overallAnalysisStatuses).meta({
      description:
        '`pending`: being written. `ready`: `output` is set. `failed`: the model gave no usable answer; generate again to retry',
    }),
    output: OverallAnalysisOutput.optional().meta({ description: 'When `ready`; left out of the list' }),
    window: OverallAnalysisWindow.optional().meta({ description: 'The input it was built from, when `ready`' }),
    locale: z.enum(['de', 'en']).optional().meta({ description: 'The language it was written in' }),
    prompt: z.string().optional().meta({ description: 'The prompt that wrote it, `<id>@<version>`' }),
    model: z.string().optional().meta({ description: 'The model that wrote it' }),
    requestedAt: z.iso.datetime({ offset: true }),
    completedAt: z.iso.datetime({ offset: true }).optional(),
  })
  .meta({ id: 'OverallAnalysis' });
export type OverallAnalysis = z.output<typeof OverallAnalysis>;

/** Most versions the list returns, newest first. */
export const OVERALL_ANALYSIS_LIST_MAX = 100;

export const overallAnalysisAvailabilities = ['available', 'not_configured', 'ai_consent_required'] as const;

export const OverallAnalysisList = z
  .object({
    availability: z.enum(overallAnalysisAvailabilities).meta({
      description:
        'Whether a new one can be generated: `not_configured` (AI is switched off on the server) or `ai_consent_required` (no active AI training/coach consent)',
    }),
    versions: z
      .array(OverallAnalysis)
      .max(OVERALL_ANALYSIS_LIST_MAX)
      .meta({ description: 'The newest versions first, without `output`' }),
  })
  .meta({ id: 'OverallAnalysisList' });
export type OverallAnalysisList = z.output<typeof OverallAnalysisList>;
