import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, jsonb, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';

import { profiles } from './account.js';
import { app } from './app.js';

// The coach chat (#86, ADR-0011): one thread per user, the changes its write tools made and how to undo them.
// Row-level security and grants are hand-written SQL in supabase/migrations.

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const coachMessageSenders = ['user', 'assistant'] as const;

/** A message of the user's coach thread. Deleting the history deletes them all, and their changes with them. */
export const coachMessages = app.table(
  'coach_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    /** Who wrote it (the API calls it `role`): the user, or the coach. */
    sender: text('sender', { enum: coachMessageSenders }).notNull(),
    text: text('text').notNull(),
    /** An assistant message's tool calls: `[{ name, ok }]`, for the record. No arguments, no results. */
    tools: jsonb('tools'),
    /** `<id>@<version>` of the prompt and the model that wrote an assistant message. */
    prompt: text('prompt'),
    modelId: text('model_id'),
    /**
     * Whether the turn ran with the AI nutrition consent, so its messages may hold diary data. Without that consent a
     * later turn leaves them out of what the model sees.
     */
    nutrition: boolean('nutrition').notNull().default(false),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('coach_messages_user_idx').on(t.userId, t.createdAt),
    unique('coach_messages_id_user_key').on(t.id, t.userId),
    check('coach_messages_sender_check', sql`${t.sender} in ('user', 'assistant')`),
    check('coach_messages_text_check', sql`length(${t.text}) <= 20000`),
  ],
);

/**
 * One write of a coach tool: the card the chat shows for it and the rows it touched, each with its state before
 * (null: created) and its version after, so an undo can restore them only while nobody has changed them since.
 */
export const coachChanges = app.table(
  'coach_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    /** The assistant message whose turn made the change. */
    messageId: uuid('message_id').notNull(),
    tool: text('tool').notNull(),
    card: jsonb('card').notNull(),
    /** `[{ entity, id, before, from, version }]`. An undo of a later change moves `version` on (ADR-0011). */
    rows: jsonb('rows').notNull(),
    undoneAt: timestamptz('undone_at'),
    /** The statement's clock, not the transaction's: the changes of one turn keep the order they were made in. */
    createdAt: timestamptz('created_at')
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    // The message of the same user: a foreign key alone is checked without row-level security.
    foreignKey({ columns: [t.messageId, t.userId], foreignColumns: [coachMessages.id, coachMessages.userId] }).onDelete(
      'cascade',
    ),
    index('coach_changes_message_idx').on(t.messageId),
    check('coach_changes_rows_check', sql`jsonb_typeof(${t.rows}) = 'array'`),
  ],
);
