import * as z from 'zod';

// The coach chat (#86, ADR-0011): one thread per user. The coach answers with text and, for every change its tools
// made, a card with an overview of the changed object and an undo action. Card kinds grow phase by phase (nutrition
// now, strength and endurance later): `kind` and `action` are open strings (ADR-0008), and each kind carries its own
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

export const CoachCard = z
  .object({
    id: z.uuid().meta({ description: 'The change’s id: undo it with `POST /v1/ai/coach/changes/{id}/undo`' }),
    kind: z.string().meta({
      description:
        'Which payload is set: `meal`, `recipe` or `dish` for now; more kinds follow. Skip a card of a kind you don’t know',
    }),
    action: z.string().meta({ description: '`created`, `updated` or `deleted`' }),
    undoneAt: z.iso.datetime({ offset: true }).optional().meta({ description: 'Set once the change was undone' }),
    meal: CoachMealCard.optional(),
    recipe: CoachRecipeCard.optional(),
    dish: CoachDishCard.optional(),
  })
  .meta({
    id: 'CoachCard',
    description:
      'An overview of an object the coach created, changed or removed, as the change left it. Links: `meal` to the diary day, `recipe` and `dish` to the object',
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
