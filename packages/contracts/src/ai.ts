import * as z from 'zod';

import { ExerciseEquipment } from './exercise.js';
import { ActivitySport } from './activity.js';
import { FoodBasis } from './food.js';
import { PlanFocus } from './plan.js';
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

/** The AI analysis of a strength workout (#520): the same states and fields as an activity's. */
export const WorkoutAnalysis = ActivityAnalysis.meta({ id: 'WorkoutAnalysis' });
export type WorkoutAnalysis = z.output<typeof WorkoutAnalysis>;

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

// AI plan generation (task 4.2): a goal in a few choices becomes a training plan of whole weeks, validated on the
// server (progression, rest days, the chosen training days and time) and saved as an `active` plan with source `ai`.

/** Longest generated plan, in weeks. */
export const PLAN_GENERATION_MAX_WEEKS = 16;

export const PlanGenerationRequest = z
  .strictObject({
    focus: PlanFocus,
    goal: z
      .string()
      .trim()
      .min(1)
      .max(300)
      // PostgreSQL text can't hold NUL: refused before the goal goes to the provider.
      .refine((goal) => !goal.includes('\u0000'), 'NUL')
      .nullable()
      .default(null)
      .meta({
        description: 'The goal in the user’s own words; sent to the AI provider and saved as the plan’s goal',
        example: 'First half marathon in April',
      }),
    sports: z
      // Other sports (padel, HIIT …) are logged, not planned by the generator.
      .array(ActivitySport.exclude(['other']))
      .max(3)
      .default([])
      .refine((list) => new Set(list).size === list.length, 'duplicate')
      .meta({
        description: 'The endurance sports to plan: at least one for `endurance` and `hybrid`, none for `strength`',
      }),
    experience: z.enum(trainingExperiences),
    startDate: z.iso.date().meta({ description: 'The plan’s first day (the user’s local day)' }),
    weeks: z.int().min(1).max(PLAN_GENERATION_MAX_WEEKS),
    daysPerWeek: z
      .int()
      .min(1)
      .max(6)
      .meta({ description: 'Most training days in a week; every week keeps a rest day' }),
    hoursPerWeek: z.number().min(1).max(20).meta({ description: 'The training time available in a week, in hours' }),
  })
  .refine((r) => (r.focus === 'strength') === (r.sports.length === 0), {
    message: 'sports for endurance and hybrid only',
    path: ['sports'],
  })
  // The plan's last day stays within four-digit years, like every date the API takes.
  .refine((r) => Date.parse(r.startDate) + (r.weeks * 7 - 1) * 86_400_000 <= Date.parse('9999-12-31'), {
    message: 'the plan must end by 9999-12-31',
    path: ['weeks'],
  })
  .meta({ id: 'PlanGenerationRequest' });
export type PlanGenerationRequest = z.output<typeof PlanGenerationRequest>;

// AI food recognition (task 3.8a): a meal photo and/or a short description becomes items with estimated grams and
// nutrients, plus clarifying questions when they matter; the user's answers refine the items once. The worker makes the
// calls; the client polls while `pending`. Nothing is logged: the client turns confirmed items into diary entries.

/** Longest meal description. */
export const AI_RECOGNITION_MAX_TEXT = 500;
/** Largest meal photo Storage accepts (JPEG, PNG or WebP). */
export const AI_RECOGNITION_MAX_PHOTO_BYTES = 8 * 1024 * 1024;

export const AiRecognitionCreate = z
  .strictObject({
    text: z.string().trim().min(1).max(AI_RECOGNITION_MAX_TEXT).optional().meta({
      description: 'What was eaten, in the user’s words; with a photo, a hint',
      example: 'Auflauf mit Salat',
    }),
    photo: z.boolean().default(false).meta({ description: 'A photo will be uploaded: the response carries its URL' }),
    id: z.uuid().optional().meta({
      description:
        'Chosen by the client, so a retry after a lost response gets the same recognition back (with a new upload URL while it awaits the photo) instead of creating another. A replay costs no quota; the same id with another body is `already_exists`',
    }),
    dishes: z.boolean().default(false).meta({
      description:
        'The client reads dishes: the recognition then carries `dishes`, and a dish’s ingredients are separate `items`. Without it a dish is one item (its eaten share), as before, so older builds keep decoding the recognition',
    }),
  })
  .refine((body) => body.photo || body.text !== undefined, { message: 'text or photo' })
  .meta({ id: 'AiRecognitionCreate', description: 'A description, a photo, or both' });
export type AiRecognitionCreate = z.output<typeof AiRecognitionCreate>;

// Nullable enum fields use their value lists inline: a nullable `$ref` becomes `anyOf`, which the Swift generator drops.
export const aiRecognitionStatuses = ['awaiting_upload', 'pending', 'ready', 'failed'] as const;
export const aiRecognitionErrors = [
  'upload_missing',
  'photo_missing',
  'invalid_photo',
  'consent_required',
  'output_invalid',
  'internal_error',
] as const;
export const aiRecognitionConfidences = ['low', 'medium', 'high'] as const;

const nutrient = (description: string) => z.number().min(0).nullable().meta({ description });

/** Nutrient estimate of an item's grams, the fields of a diary entry's snapshot (`DiaryNutrients`). */
export const AiRecognitionNutrients = z
  .object({
    energyKcal: nutrient('kcal'),
    energyKj: nutrient('kJ'),
    protein: nutrient('g'),
    fat: nutrient('g'),
    saturatedFat: nutrient('g'),
    carbohydrate: nutrient('g'),
    sugar: nutrient('g'),
    fibre: nutrient('g'),
    salt: nutrient('g'),
    water: nutrient('g, never estimated'),
    alcohol: nutrient('g'),
  })
  .meta({ id: 'AiRecognitionNutrients' });
export type AiRecognitionNutrients = z.output<typeof AiRecognitionNutrients>;

// Catalog matching (task 3.8b): each item's catalog candidates, found by the worker when it stores the items.
export const aiRecognitionMatchSources = ['bls', 'off', 'custom', 'ai_estimate'] as const;
/** Most catalog candidates per item. */
export const AI_RECOGNITION_MAX_MATCHES = 3;
const per100 = (description: string) =>
  z
    .number()
    .min(0)
    .nullable()
    .meta({ description: `${description} per 100 g/ml` });

export const AiRecognitionMatch = z
  .object({
    source: z.enum(aiRecognitionMatchSources).meta({
      description:
        'A catalog dataset, one of the user’s custom foods, or `ai_estimate`: no catalog food fits, log the item’s own `nutrients`',
    }),
    ref: z.string().nullable().meta({
      description:
        'The food in its dataset (`GET /v1/foods/{source}/{ref}`; a custom food’s id), as a diary entry references it. `null` for `ai_estimate`',
    }),
    name: z.string().meta({ description: 'In the recognition’s language where the dataset has it' }),
    brand: z.string().nullable(),
    basis: FoodBasis,
    energyKcal: per100('kcal'),
    protein: per100('g'),
    carbohydrate: per100('g'),
    fat: per100('g'),
  })
  .meta({ id: 'AiRecognitionMatch' });
export type AiRecognitionMatch = z.output<typeof AiRecognitionMatch>;

export const AiRecognitionItem = z
  .object({
    id: z.string().meta({ description: 'Stable within the recognition’s current items' }),
    name: z.string().meta({ description: 'In the user’s language' }),
    searchTerm: z.string().meta({ description: 'A normalised food name to look up in the catalog' }),
    grams: z.number().gt(0).meta({ description: 'Estimated amount in grams' }),
    confidence: z.enum(aiRecognitionConfidences),
    nutrients: AiRecognitionNutrients.meta({ description: 'AI estimate for `grams`; `null`: not estimated' }),
    matches: z.array(AiRecognitionMatch).min(1).max(AI_RECOGNITION_MAX_MATCHES).meta({
      description:
        'The best catalog candidates, best first, at most 3; a single `ai_estimate` when no catalog food fits. The item’s own `nutrients` can always be logged instead',
    }),
  })
  .meta({ id: 'AiRecognitionItem' });
export type AiRecognitionItem = z.output<typeof AiRecognitionItem>;

export const AiRecognitionQuestion = z
  .object({
    id: z.string(),
    text: z.string().meta({ description: 'In the user’s language', example: 'War Käse auf dem Auflauf?' }),
    options: z.array(z.string()).meta({ description: 'Suggested answers; any short text is accepted' }),
  })
  .meta({ id: 'AiRecognitionQuestion' });
export type AiRecognitionQuestion = z.output<typeof AiRecognitionQuestion>;

/** Most dishes in one recognition. */
export const AI_RECOGNITION_MAX_DISHES = 5;

export const AiRecognitionDish = z
  .object({
    id: z.string().meta({ description: 'Stable within the recognition’s current dishes' }),
    name: z.string().meta({ description: 'In the user’s language', example: 'Spaghetti bolognese' }),
    eatenFraction: z.number().gt(0).max(1).nullable().meta({
      description:
        'The share of the dish the user ate, if the input says so (e.g. 0.5 for "half"); `null`: not said, the whole dish',
    }),
    itemIds: z.array(z.string()).min(1).meta({
      description: 'Its ingredients, ids of `items`, in order. Their `grams` and `nutrients` are the whole dish’s',
    }),
  })
  .meta({ id: 'AiRecognitionDish', description: 'A dish of the meal: a name and its ingredients' });
export type AiRecognitionDish = z.output<typeof AiRecognitionDish>;

export const AiRecognitionAnswer = z
  .strictObject({ questionId: z.string().min(1).max(16), answer: z.string().trim().min(1).max(200) })
  .meta({ id: 'AiRecognitionAnswer' });
export type AiRecognitionAnswer = z.output<typeof AiRecognitionAnswer>;

export const AiRecognitionAnswers = z
  .strictObject({ answers: z.array(AiRecognitionAnswer).min(1).max(10) })
  .meta({ id: 'AiRecognitionAnswers', description: 'Answers to some or all questions; each question at most once' });
export type AiRecognitionAnswers = z.output<typeof AiRecognitionAnswers>;

export const AiRecognition = z
  .object({
    id: z.uuid(),
    status: z.enum(aiRecognitionStatuses).meta({
      description:
        '`awaiting_upload`: upload the photo, then submit. `pending`: the model is working (poll). `ready`: `items` are set. `failed`: see `error`',
    }),
    error: z.enum(aiRecognitionErrors).nullable().meta({ description: 'Why it failed; set exactly when `failed`' }),
    source: z.enum(['ai_photo', 'ai_text']).meta({ description: 'The diary entry source of its items' }),
    text: z.string().nullable().meta({ description: 'The description it was made from' }),
    items: z.array(AiRecognitionItem).meta({
      description: 'The current estimate: the refined items once the answers are worked in, otherwise the first ones',
    }),
    dishes: z.array(AiRecognitionDish).max(AI_RECOGNITION_MAX_DISHES).optional().meta({
      description:
        'Only for a recognition created with `dishes: true`: the dishes of the current estimate, each grouping some of `items`. Items in no dish are plain foods. Empty while pending or when the meal is no dish',
    }),
    questions: z.array(AiRecognitionQuestion).meta({ description: 'Clarifying questions of the first estimate' }),
    answers: z.array(AiRecognitionAnswer).meta({ description: 'The user’s answers, once given; empty before' }),
    refined: z.boolean().meta({ description: '`items` include the answers' }),
    answerable: z.boolean().meta({ description: 'The questions can be answered now' }),
    locale: z.enum(['de', 'en']).nullable().meta({ description: 'The language of the latest call' }),
    prompt: z.string().nullable().meta({ description: 'The prompt of the latest call, `<id>@<version>`' }),
    model: z.string().nullable().meta({ description: 'The model of the latest call' }),
    createdAt: z.iso.datetime({ offset: true }),
    completedAt: z.iso.datetime({ offset: true }).nullable(),
  })
  .meta({ id: 'AiRecognition' });
export type AiRecognition = z.output<typeof AiRecognition>;

export const AiRecognitionUpload = z
  .object({
    recognition: AiRecognition,
    upload: z
      .object({
        url: z.url().meta({ description: 'Send the photo with `PUT` to this URL, as the raw body. Single use' }),
        maxBytes: z.int().meta({ description: 'Largest photo Storage accepts' }),
        contentTypes: z.array(z.string()).meta({ description: 'The `Content-Type`s Storage accepts' }),
      })
      .optional()
      .meta({ description: 'Short-lived signed upload URL for the photo; absent without a photo' }),
  })
  .meta({ id: 'AiRecognitionUpload' });
export type AiRecognitionUpload = z.output<typeof AiRecognitionUpload>;
