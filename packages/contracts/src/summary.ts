import * as z from 'zod';

import { loadModelResponse } from './training-load.js';

// Weekly summary (task 4.7): training and nutrition of one calendar week, computed on request from the user's records
// (packages/domain → summary/weekly). Response vocabularies that can grow are open strings with the known values in
// their description (ADR-0008). SI units: seconds, metres, kilograms, kcal and grams.

const day = z.iso.date();
const count = z.int().min(0);
const amount = z.number().min(0);

/** Bounds of `week`, so the week's days stay plain four-digit-year dates. */
export const MIN_SUMMARY_WEEK = '2000-01-01';
export const MAX_SUMMARY_WEEK = '2100-12-31';

export const WeeklySummaryQuery = z.strictObject({
  week: day
    .refine((date) => date >= MIN_SUMMARY_WEEK && date <= MAX_SUMMARY_WEEK, 'from 2000-01-01 to 2100-12-31')
    .optional()
    .meta({
      description:
        'A day of the week to summarise, from 2000-01-01 to 2100-12-31; the week starts on the user’s week-start day. Default: the last complete week',
    }),
});
export type WeeklySummaryQuery = z.output<typeof WeeklySummaryQuery>;

/** Inline, not a component: a nullable `$ref` would become `anyOf`, which the Swift generator drops. */
const macros = () => z.object({ kcal: amount, proteinG: amount, carbsG: amount, fatG: amount });

/** `GET /v1/summaries/weekly`. */
export const WeeklySummary = z
  .object({
    weekStart: day,
    /** The week's last day (inclusive). */
    weekEnd: day,
    /** Whether the week is over in the user’s time zone; otherwise the numbers are the week so far. */
    complete: z.boolean(),
    training: z.object({
      plan: z
        .object({ planned: count, done: count, skipped: count, open: count, completionPercent: count })
        .nullable()
        .meta({ description: 'The week’s planned training sessions of the user’s plans; null without any' }),
      sessions: count.meta({ description: 'Endurance activities and strength workouts' }),
      trainingDays: z
        .array(day)
        .meta({ description: 'The week’s days with at least one activity or finished strength workout, ascending' }),
      durationS: amount,
      distanceM: amount,
      load: amount.nullable().meta({ description: 'Sum of the scored sessions’ load, on `loadModel`' }),
      loadModel: loadModelResponse,
      unscoredSessions: count,
      averageRpe: z.number().min(1).max(10).nullable(),
      rpeRatings: count,
      sports: z
        .array(
          z.object({
            sport: z
              .string()
              .meta({ description: 'Activity sport: run, ride, hike, swim_pool, swim_open_water, other' }),
            sessions: count,
            durationS: amount,
            distanceM: amount,
          }),
        )
        .meta({ description: 'Endurance volume per sport, most time first' }),
      strength: z.object({ workouts: count, durationS: amount, workingSets: count, volumeKg: amount }),
      fitness: z
        .object({ ctl: z.number(), ctlChange: z.number().nullable(), tsb: z.number() })
        .nullable()
        .meta({ description: 'Fitness (CTL) and form (TSB) at the end of the week; the change is over the week' }),
    }),
    nutrition: z.object({
      daysLogged: count,
      averageIntake: macros().nullable().meta({ description: 'Mean per logged day' }),
      averageTarget: macros().nullable().meta({ description: 'Mean target over the logged days that have one' }),
      daysWithTarget: count,
      daysOnTarget: count.meta({ description: 'Logged days with energy within 10 % of the target' }),
    }),
    highlights: z.array(z.string()).meta({
      description:
        'What stands out, most important first: plan_complete, plan_missed, no_training, high_rpe, kcal_on_target, kcal_above_target, kcal_below_target, protein_low, few_days_logged, no_nutrition',
    }),
  })
  .meta({ id: 'WeeklySummary' });
export type WeeklySummary = z.output<typeof WeeklySummary>;
