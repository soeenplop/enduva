// The coach thread (#86, ADR-0011): one per user, read newest first and returned oldest first, with the cards of each
// assistant message's changes.
import { COACH_THREAD_MAX, type CoachCard, type CoachMessage } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { cardsOf } from './changes.js';

type Row = { id: string; role: 'user' | 'assistant'; text: string; created_at: string };

/**
 * The newest `limit` messages, oldest first, with their cards. `nutrition: false` leaves out the messages of turns
 * that ran with the AI nutrition consent, which may hold diary data.
 */
export async function threadMessages(
  tx: Transaction,
  limit = COACH_THREAD_MAX,
  { nutrition = true }: { nutrition?: boolean } = {},
): Promise<CoachMessage[]> {
  const { rows } = await tx.execute<Row>(
    sql`select id, sender as role, text, to_json(created_at)#>>'{}' as created_at from app.coach_messages
        where user_id = app.current_user_id() and (${nutrition} or not nutrition)
        -- A turn's two messages share the transaction's time: the reply comes after the message.
        order by created_at desc, sender = 'assistant' desc, id desc limit ${limit}`,
  );
  rows.reverse();
  const cards = await cardsOf(
    tx,
    rows.filter((r) => r.role === 'assistant').map((r) => r.id),
  );
  return rows.map((row) => messageOf(row, cards.get(row.id) ?? []));
}

export const messageOf = (row: Row, cards: CoachCard[]): CoachMessage => ({
  id: row.id,
  role: row.role,
  text: row.text,
  cards,
  createdAt: row.created_at,
});

export async function insertMessage(
  tx: Transaction,
  message: {
    role: 'user' | 'assistant';
    text: string;
    tools?: readonly { name: string; ok: boolean }[];
    prompt?: string;
    modelId?: string;
    /** The turn ran with the AI nutrition consent. */
    nutrition: boolean;
  },
): Promise<Row> {
  const { rows } = await tx.execute<Row>(
    sql`insert into app.coach_messages (user_id, sender, text, tools, prompt, model_id, nutrition)
        values (app.current_user_id(), ${message.role}, ${message.text},
                ${message.tools === undefined ? null : JSON.stringify(message.tools)}::jsonb, ${message.prompt ?? null},
                ${message.modelId ?? null}, ${message.nutrition})
        returning id, sender as role, text, to_json(created_at)#>>'{}' as created_at`,
  );
  return rows[0]!;
}

/** A card in a line, for the model's view of earlier turns: what changed, not the numbers. */
export function describeCard(card: CoachCard): string {
  const what =
    card.meal !== undefined
      ? `${card.meal.meal} on ${card.meal.date}`
      : card.recipe !== undefined
        ? `recipe "${card.recipe.name}"`
        : card.dish !== undefined
          ? `dish "${card.dish.name}" (${card.dish.dishId})`
          : card.workout !== undefined
            ? `workout "${card.workout.title}" on ${card.workout.date} (${card.workout.workoutId})`
            : card.routine !== undefined
              ? `routine "${card.routine.name}" (${card.routine.routineId})`
              : card.kind;
  return `${card.action} ${what}${card.undoneAt === undefined ? '' : ', undone by the user'}`;
}
