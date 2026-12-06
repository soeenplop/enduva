import * as z from 'zod';

import { ExerciseEquipment } from './exercise.js';
import { RoutineData } from './strength.js';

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

// AI routine generation (task 2.11): a goal in a few choices becomes a weekly program of routines, validated against
// the exercise library and volume limits on the server. Nothing is saved: the client saves the drafts it keeps.

export const routineGoals = ['strength', 'hypertrophy', 'general_fitness'] as const;
export const trainingExperiences = ['beginner', 'intermediate', 'advanced'] as const;

export const RoutineGenerationRequest = z
  .strictObject({
    goal: z.enum(routineGoals),
    daysPerWeek: z.int().min(1).max(6),
    experience: z.enum(trainingExperiences),
    equipment: z
      .array(ExerciseEquipment)
      .max(12)
      .refine((list) => new Set(list).size === list.length, 'duplicate')
      .meta({ description: 'Available equipment; bodyweight exercises (`none`) are always allowed' }),
  })
  .meta({ id: 'RoutineGenerationRequest' });
export type RoutineGenerationRequest = z.output<typeof RoutineGenerationRequest>;

export const GeneratedProgram = z
  .object({
    name: z.string().meta({ description: 'A name for the program, e.g. for a folder' }),
    routines: z
      .array(RoutineData)
      .min(1)
      .max(6)
      .meta({ description: 'One routine per training day, unsaved, within the volume limits' }),
    prompt: z.string().meta({ description: 'The prompt that wrote it, `<id>@<version>`' }),
    model: z.string().meta({ description: 'The model that wrote it' }),
  })
  .meta({ id: 'GeneratedProgram' });
export type GeneratedProgram = z.output<typeof GeneratedProgram>;
