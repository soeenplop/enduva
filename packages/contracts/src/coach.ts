import * as z from 'zod';

// The coach chat (#86, ADR-0011): one thread per user. The coach answers with text and, for every change its tools
// made, a card with an overview of the changed object and an undo action. Card kinds grew phase by phase (nutrition,
// strength, then plans and endurance): `kind` and `action` are open strings (ADR-0008), and each kind carries its own
// optional payload, so a client skips a card whose kind it doesn't know and keeps reading the rest.

/** Longest message a user can send. */
export const COACH_MESSAGE_MAX_LENGTH = 2000;
/** Most messages the thread returns: the newest ones, oldest first. */
export const COACH_THREAD_MAX = 200;

export const CoachMessageRequest = z
  .strictObject({ text: z.string().trim().min(1).max(COACH_MESSAGE_MAX_LENGTH) })
  .meta({ id: 'CoachMessageRequest' });
export type CoachMessageRequest = z.output<typeof CoachMessageRequest>;

const kcal = z.number().nullable();
export const CoachMacros = z
  .object({ energyKcal: kcal, protein: kcal, carbohydrate: kcal, fat: kcal })
  .meta({ id: 'CoachMacros', description: 'Energy in kcal, macros in g; null where unknown' });
export type CoachMacros = z.output<typeof CoachMacros>;

export const CoachMealCardItem = z
  .object({
    entryId: z.uuid(),
    name: z.string().nullable(),
    amount: z.number().nullable(),
    amountUnit: z.string().nullable().meta({ description: '`g` or `ml`' }),
    servingCount: z.number().nullable(),
    servingUnit: z.string().nullable(),
    nutrients: CoachMacros,
    changed: z.boolean().meta({ description: 'Added or changed by this change' }),
    removed: z.boolean().meta({ description: 'Removed by this change; not counted in the totals' }),
  })
  .meta({ id: 'CoachMealCardItem' });

export const CoachMealCard = z
  .object({
    date: z.iso.date(),
    meal: z.string().meta({ description: '`breakfast`, `lunch`, `dinner` or `snack`' }),
    items: z.array(CoachMealCardItem).meta({ description: 'The meal’s entries after the change, and removed ones' }),
    totals: CoachMacros,
  })
  .meta({ id: 'CoachMealCard', description: 'A meal of the diary, as the change left it' });

const CoachCardIngredient = z
  .object({ name: z.string(), amount: z.number(), amountUnit: z.string(), energyKcal: z.number().nullable() })
  .meta({ id: 'CoachCardIngredient' });

export const CoachRecipeCard = z
  .object({
    recipeId: z.uuid(),
    name: z.string(),
    servings: z.number().nullable(),
    totalGrams: z.number().nullable(),
    ingredients: z.array(CoachCardIngredient),
    nutrients: CoachMacros.meta({ description: 'The whole recipe’s totals' }),
  })
  .meta({ id: 'CoachRecipeCard' });

export const CoachDishCard = z
  .object({
    dishId: z.uuid(),
    name: z.string(),
    cookedOn: z.iso.date(),
    servings: z.number().nullable(),
    totalGrams: z.number().nullable(),
    finished: z.boolean(),
    remainingFraction: z.number().meta({ description: 'Share of the batch left, 0–1' }),
    ingredients: z.array(CoachCardIngredient),
    nutrients: CoachMacros.meta({ description: 'The whole batch’s totals' }),
    portions: z
      .array(
        z
          .object({
            entryId: z.uuid(),
            date: z.iso.date(),
            meal: z.string(),
            fraction: z.number(),
            energyKcal: z.number().nullable(),
          })
          .meta({ id: 'CoachDishPortion' }),
      )
      .meta({ description: 'The diary entries that ate from it' }),
  })
  .meta({ id: 'CoachDishCard' });

/** `count` equal sets in a row, e.g. 3 × 8 · 80 kg; null where a value isn’t set. */
const setGroup = {
  count: z.int().min(1).meta({ description: 'How many equal sets in a row' }),
  kind: z.string().meta({ description: '`normal`, `warmup`, `drop` or `failure`' }),
  reps: z.number().nullable(),
  weightKg: z.number().nullable(),
  durationS: z.number().nullable(),
  distanceM: z.number().nullable(),
};
const cardExerciseName = z.string().nullable().meta({ description: 'In the user’s language; null: it was deleted' });

export const CoachWorkoutCard = z
  .object({
    workoutId: z.uuid(),
    title: z.string(),
    date: z.iso.date().meta({ description: 'The local day it started' }),
    durationMin: z.number(),
    volumeKg: z.number().meta({ description: 'Weight × reps of the completed working sets' }),
    rpe: z.number().nullable().meta({ description: 'Session RPE' }),
    exercises: z.array(
      z
        .object({
          name: cardExerciseName,
          sets: z.array(z.object(setGroup).meta({ id: 'CoachWorkoutSets' })),
        })
        .meta({ id: 'CoachWorkoutCardExercise' }),
    ),
  })
  .meta({ id: 'CoachWorkoutCard', description: 'A finished strength workout' });

export const CoachRoutineCard = z
  .object({
    routineId: z.uuid(),
    name: z.string(),
    exercises: z.array(
      z
        .object({
          name: cardExerciseName,
          restS: z.number().nullable().meta({ description: 'Rest after each set' }),
          sets: z.array(
            z
              .object({
                ...setGroup,
                repsMax: z.number().nullable().meta({ description: 'Upper end of a rep range from `reps`' }),
              })
              .meta({ id: 'CoachRoutineSets' }),
          ),
        })
        .meta({ id: 'CoachRoutineCardExercise' }),
    ),
  })
  .meta({ id: 'CoachRoutineCard', description: 'A strength routine with its target sets' });

export const CoachPlanSession = z
  .object({
    sessionId: z.uuid(),
    date: z.iso.date().meta({ description: 'The day it is planned for, after the change' }),
    movedFrom: z.iso.date().nullable().meta({ description: 'The day it was planned for before this change moved it' }),
    kind: z.string().meta({ description: '`endurance`, `strength` or `rest`' }),
    sport: z.string().nullable().meta({ description: 'The sport of an endurance session' }),
    title: z.string().nullable(),
    durationS: z.number().nullable(),
    distanceM: z.number().nullable(),
    zone: z.number().nullable().meta({ description: 'Target heart-rate zone, 1–5' }),
    status: z.string().meta({ description: '`planned`, `moved`, `done` or `skipped`' }),
    change: z.string().meta({ description: 'What this change did to it: `added`, `changed` or `removed`' }),
  })
  .meta({ id: 'CoachPlanSession' });
export type CoachPlanSession = z.output<typeof CoachPlanSession>;

export const CoachSessionsCard = z
  .object({
    planId: z.uuid(),
    planName: z.string(),
    sessions: z.array(CoachPlanSession).meta({ description: 'The changed sessions, by day' }),
  })
  .meta({ id: 'CoachSessionsCard', description: 'Sessions of a training plan the change added, changed or removed' });

export const CoachPlanCard = z
  .object({
    planId: z.uuid(),
    name: z.string(),
    status: z.string().meta({ description: '`active`, `completed` or `archived`' }),
    startDate: z.iso.date(),
    endDate: z.iso.date().meta({ description: 'The last day, inclusive' }),
    sessionCount: z.int().meta({ description: 'Its training sessions, rest days not counted' }),
    weeks: z
      .array(
        z
          .object({
            startDate: z.iso.date(),
            sessions: z.int().meta({ description: 'Training sessions in these seven days' }),
            durationS: z.number().meta({ description: 'Their planned time together' }),
          })
          .meta({ id: 'CoachPlanWeek' }),
      )
      .meta({ description: 'The weeks that have training, counted from the plan’s start' }),
    sessions: z
      .array(CoachPlanSession)
      .meta({ description: 'The training sessions by day, for a short plan; empty for a longer one: show the weeks' }),
  })
  .meta({ id: 'CoachPlanCard', description: 'A training plan' });

export const CoachActivityCard = z
  .object({
    activityId: z.uuid(),
    title: z.string().nullable(),
    date: z.iso.date().meta({ description: 'The local day it started' }),
    sport: z.string(),
    durationS: z.number().meta({ description: 'Moving time, or else the elapsed time' }),
    distanceM: z.number().nullable(),
    speedMps: z.number().nullable().meta({ description: 'Average speed in m/s: show a pace, for a ride km/h' }),
    rpe: z.number().nullable(),
  })
  .meta({ id: 'CoachActivityCard', description: 'An endurance activity' });

export const CoachCard = z
  .object({
    id: z.uuid().meta({ description: 'The change’s id: undo it with `POST /v1/ai/coach/changes/{id}/undo`' }),
    kind: z.string().meta({
      description:
        'Which payload is set: `meal`, `recipe`, `dish`, `workout`, `routine`, `plan`, `sessions` or `activity`; more kinds may follow. Skip a card of a kind you don’t know',
    }),
    action: z.string().meta({ description: '`created`, `updated` or `deleted`' }),
    undoneAt: z.iso.datetime({ offset: true }).optional().meta({ description: 'Set once the change was undone' }),
    meal: CoachMealCard.optional(),
    recipe: CoachRecipeCard.optional(),
    dish: CoachDishCard.optional(),
    workout: CoachWorkoutCard.optional(),
    routine: CoachRoutineCard.optional(),
    plan: CoachPlanCard.optional(),
    sessions: CoachSessionsCard.optional(),
    activity: CoachActivityCard.optional(),
  })
  .meta({
    id: 'CoachCard',
    description:
      'An overview of an object the coach created, changed or removed, as the change left it. Links: `meal` to the diary day, `plan` and `sessions` to the plan calendar, the others to the object',
  });
export type CoachCard = z.output<typeof CoachCard>;

export const CoachMessage = z
  .object({
    id: z.uuid(),
    role: z.string().meta({ description: '`user` or `assistant`' }),
    text: z.string().meta({ description: 'Plain text; may be empty for an assistant message with cards' }),
    cards: z.array(CoachCard).meta({ description: 'The changes the coach made in this turn (assistant only)' }),
    createdAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: 'CoachMessage' });
export type CoachMessage = z.output<typeof CoachMessage>;

export const CoachThread = z
  .object({
    availability: z.string().meta({
      description:
        'Whether a message can be sent: `available`, `not_configured` (AI is switched off on the server) or `ai_consent_required` (no active AI training/coach consent)',
    }),
    nutrition: z.boolean().meta({
      description: 'Whether the coach may read and change the diary, recipes and dishes (the AI nutrition consent)',
    }),
    messages: z.array(CoachMessage).meta({ description: 'The newest 200, oldest first' }),
  })
  .meta({ id: 'CoachThread' });
export type CoachThread = z.output<typeof CoachThread>;

export const CoachReply = z
  .object({ message: CoachMessage.meta({ description: 'The user’s message' }), reply: CoachMessage })
  .meta({ id: 'CoachReply' });
export type CoachReply = z.output<typeof CoachReply>;
