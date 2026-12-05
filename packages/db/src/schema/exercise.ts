import { sql } from 'drizzle-orm';
import { check, index, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { profiles } from './account.js';
import { app } from './app.js';

// Exercise library (task 2.1): global exercises seeded from an open dataset (owner_user_id null) and users' private
// custom exercises. Row-level security, grants and the seed are hand-written SQL in supabase/migrations.

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const inList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

export const exerciseTypes = [
  'weight_reps',
  'bodyweight_reps',
  'weighted_bodyweight',
  'assisted_bodyweight',
  'duration',
  'distance_duration',
] as const;
export const exerciseEquipment = [
  'none',
  'barbell',
  'dumbbell',
  'kettlebell',
  'machine',
  'cable',
  'bands',
  'ez_bar',
  'exercise_ball',
  'medicine_ball',
  'foam_roll',
  'other',
] as const;
export const exerciseMuscles = [
  'abdominals',
  'abductors',
  'adductors',
  'biceps',
  'calves',
  'chest',
  'forearms',
  'glutes',
  'hamstrings',
  'lats',
  'lower_back',
  'middle_back',
  'neck',
  'quadriceps',
  'shoulders',
  'traps',
  'triceps',
] as const;
export const exerciseMechanics = ['compound', 'isolation'] as const;
export const exerciseForces = ['push', 'pull', 'static'] as const;
/** `custom`: a user's own exercise. Every other source is a seeded dataset (packages/db/scripts/import-exercises.mjs). */
export const exerciseSources = ['custom', 'free_exercise_db'] as const;
export const exerciseLocales = ['de', 'en'] as const;

export const exercises = app.table(
  'exercises',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** null: a global library exercise, readable by every user. Otherwise the private exercise of this user. */
    ownerUserId: uuid('owner_user_id').references(() => profiles.userId, { onDelete: 'cascade' }),
    /** Stable key of a global exercise; null for custom ones. */
    slug: text('slug'),
    type: text('type', { enum: exerciseTypes }).notNull(),
    equipment: text('equipment', { enum: exerciseEquipment }).notNull(),
    primaryMuscles: text('primary_muscles', { enum: exerciseMuscles })
      .array()
      .notNull()
      .default(sql`'{}'`),
    secondaryMuscles: text('secondary_muscles', { enum: exerciseMuscles })
      .array()
      .notNull()
      .default(sql`'{}'`),
    mechanic: text('mechanic', { enum: exerciseMechanics }),
    force: text('force', { enum: exerciseForces }),
    source: text('source', { enum: exerciseSources }).notNull().default('custom'),
    /** The dataset's own id of a seeded exercise. */
    sourceId: text('source_id'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('exercises_slug_key')
      .on(t.slug)
      .where(sql`${t.ownerUserId} is null`),
    index('exercises_owner_user_id_idx').on(t.ownerUserId),
    check('exercises_type_check', sql`${t.type} in (${inList(exerciseTypes)})`),
    check('exercises_equipment_check', sql`${t.equipment} in (${inList(exerciseEquipment)})`),
    check(
      'exercises_muscles_check',
      sql`${t.primaryMuscles} <@ array[${inList(exerciseMuscles)}]::text[] and ${t.secondaryMuscles} <@ array[${inList(exerciseMuscles)}]::text[] and cardinality(${t.primaryMuscles}) <= 17 and cardinality(${t.secondaryMuscles}) <= 17`,
    ),
    check('exercises_mechanic_check', sql`${t.mechanic} in (${inList(exerciseMechanics)})`),
    check('exercises_force_check', sql`${t.force} in (${inList(exerciseForces)})`),
    check('exercises_source_check', sql`${t.source} in (${inList(exerciseSources)})`),
    // Custom exercises belong to a user; seeded ones to nobody and carry their dataset key.
    check(
      'exercises_owner_check',
      sql`case when ${t.source} = 'custom' then ${t.ownerUserId} is not null and ${t.slug} is null and ${t.sourceId} is null
          else ${t.ownerUserId} is null and ${t.slug} is not null and ${t.sourceId} is not null end`,
    ),
    check('exercises_slug_check', sql`${t.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(${t.slug}) <= 120`),
  ],
);

/** Name, aliases and instructions of an exercise per locale. A custom exercise usually has one locale only. */
export const exerciseTranslations = app.table(
  'exercise_translations',
  {
    exerciseId: uuid('exercise_id')
      .notNull()
      .references(() => exercises.id, { onDelete: 'cascade' }),
    locale: text('locale', { enum: exerciseLocales }).notNull(),
    name: text('name').notNull(),
    aliases: text('aliases')
      .array()
      .notNull()
      .default(sql`'{}'`),
    /** One entry per step. */
    instructions: text('instructions')
      .array()
      .notNull()
      .default(sql`'{}'`),
  },
  (t) => [
    primaryKey({ columns: [t.exerciseId, t.locale] }),
    check('exercise_translations_locale_check', sql`${t.locale} in (${inList(exerciseLocales)})`),
    check(
      'exercise_translations_name_check',
      sql`length(btrim(${t.name})) between 1 and 120 and length(${t.name}) <= 120`,
    ),
    check(
      'exercise_translations_size_check',
      sql`cardinality(${t.aliases}) <= 20 and cardinality(${t.instructions}) <= 50`,
    ),
  ],
);
