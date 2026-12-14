// The coach chat's tool registry (#86, ADR-0011). A tool is a typed function the model may call in a turn: it runs in
// the turn's transaction as the request's user, so row-level security scopes everything it reads or writes to them.
// Reads return data to the model. Writes apply at once and report a change: the card the chat shows for it and the
// rows it touched, with their state before, so it can be undone. Each phase (nutrition, strength, endurance) adds its
// tools to `COACH_TOOLS` and its card kinds to the contract; nothing else changes.
import type { CoachCard } from '@enduva/contracts';
import type { Database, Transaction } from '@enduva/db';
import type * as z from 'zod';

import type { AiConsentPurpose } from '../features.js';
import type { AiLocale } from '../prompts/prompt.js';
import type { Storage } from '../../storage/storage.js';
import type { PlanEntity } from './plan-changes.js';

/** The entities a change can touch, by their sync name (`changes.ts` knows how to restore each). */
export type ChangedEntity =
  | 'diary_entry'
  | 'recipe'
  | 'dish'
  | 'routine'
  | 'workout'
  | 'workout_exercise'
  | 'workout_set'
  | 'activity'
  | PlanEntity;

/**
 * A row a write touched: its payload before (null: the write created it), its version before (`from`, null: created)
 * and after. Undoing a later change of the row moves `version` on to the restored row's (ADR-0011). Plans and planned
 * sessions have no version: theirs is a fingerprint of the row (`plan-changes.ts`).
 */
export interface ChangedRow {
  readonly entity: ChangedEntity;
  readonly id: string;
  readonly before: { readonly data: Record<string, unknown>; readonly deleted: boolean } | null;
  readonly from: number | string | null;
  readonly version: number | string;
  /** For a created workout or activity: the plan session it completed, or null. The undo refuses if that changed. */
  readonly completes?: string | null;
}

/** A card as a tool makes it; the change's id is added when it is stored. */
export type CardBody = Omit<CoachCard, 'id' | 'undoneAt'>;

export interface CoachChange {
  readonly card: CardBody;
  readonly rows: readonly ChangedRow[];
}

export interface ToolContext {
  readonly tx: Transaction;
  /** The user's local today, `YYYY-MM-DD`. */
  readonly today: string;
  /** The user's time zone (IANA). */
  readonly timeZone: string;
  readonly locale: AiLocale;
  /** The dedicated food catalog, if configured; else the catalog is in the user database. */
  readonly catalog: Database | undefined;
  /** Where the activities' full streams are, if configured. */
  readonly storage: Storage | undefined;
  /** Whether the turn runs with the AI nutrition consent; without it, no nutrition data may reach the model. */
  readonly nutrition: boolean;
  /** The model that makes the call, recorded with a plan it writes. */
  readonly modelId: string;
  /** What the daily AI quota leaves besides this turn's model calls, for the analysis a logged session queues. */
  readonly quota: number;
  /** Records a write's change. */
  readonly change: (change: CoachChange) => void;
}

export interface CoachTool<Input = unknown> {
  /** snake_case, as the model sees it. */
  readonly name: string;
  readonly description: string;
  readonly input: z.ZodType<Input>;
  /** The AI consent the tool's data needs besides the chat's own (`ai_coach`); without it the tool isn't offered. */
  readonly consent?: AiConsentPurpose;
  /**
   * What the model gets back: a read's data, bounded (`results.ts`), or a short summary of a write (`changeSummary`;
   * the card is the user's). A `ToolInputError` becomes `{ error: <message> }` for the model, a `ProblemException`
   * `{ error: <code> }`; either leaves no trace (the call's savepoint is rolled back). Any other error fails the turn.
   */
  readonly run: (ctx: ToolContext, input: Input) => Promise<unknown>;
}

/** A mistake in the model's call, told back to it in words so it can correct itself. */
export class ToolInputError extends Error {
  override readonly name = 'ToolInputError';
}

export const defineTool = <Input>(tool: CoachTool<Input>): CoachTool => tool as CoachTool;
