// The coach's changes and their undo (#86, ADR-0011). Every write of a tool records the rows it touched: their payload
// and version before (null: created) and their version after. An undo restores exactly that state, all rows or none,
// and only while every row is still at the recorded version: an edit since (by the user, a device or a later coach
// change) bumps it, and the undo is refused with `coach_change_conflict` instead of overwriting that edit. Changes
// undo in reverse order: undoing a change moves the recorded version of the older changes that ended where it began on
// to the restored row's, so they can be undone next. A restore that would eat more of a dish than there is,
// or leave sets without their workout, is refused. Training plans aren't synced: plan-changes.ts restores their rows.
import type { CoachCard } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { activityEntity } from '../../activities/activity-entity.js';
import { assertHealthDataConsent } from '../../consent/consent.js';
import { eatenShares } from '../../diary/dishes.controller.js';
import { diaryEntryEntity, dishEntity, recipeEntity } from '../../diary/entities.js';
import { refreshCompletion } from '../../plans/completion.js';
import { ProblemException } from '../../problem/problem.js';
import {
  afterWorkoutWrite,
  routineEntity,
  workoutEntity,
  workoutExerciseEntity,
  workoutSetEntity,
} from '../../strength/entities.js';
import { write } from '../../strength/synced-resource.js';
import { type SyncEntity, type SyncRow, tableOf } from '../../sync/entity.js';
import { queueAnalysisOnIngest } from '../training/analysis.js';
import { checkPlanRows, type PlanEntity, restorePlanRows, splitPlanRows } from './plan-changes.js';
import type { ChangedEntity, ChangedRow, CoachChange } from './tool.js';

type SyncedEntity = Exclude<ChangedEntity, PlanEntity>;

const ENTITIES: Readonly<Record<SyncedEntity, SyncEntity>> = {
  diary_entry: diaryEntryEntity,
  recipe: recipeEntity,
  dish: dishEntity,
  routine: routineEntity,
  workout: workoutEntity,
  workout_exercise: workoutExerciseEntity,
  workout_set: workoutSetEntity,
  activity: activityEntity,
};

/** A row's payload (API field names) and whether it is a tombstone: what an undo puts back. */
function stateOf(entity: SyncEntity, row: SyncRow): NonNullable<ChangedRow['before']> {
  return {
    data: Object.fromEntries(Object.entries(entity.columns).map(([field, column]) => [field, row[column] ?? null])),
    deleted: row.deleted_at !== null,
  };
}

/** The record of a write: `before` the row as it was (undefined: created), `after` as the write left it. */
export function changedRow(entity: SyncedEntity, after: SyncRow, before?: SyncRow): ChangedRow {
  return {
    entity,
    id: after.id,
    before: before === undefined ? null : stateOf(ENTITIES[entity], before),
    from: before === undefined ? null : before.version,
    version: after.version,
  };
}

/** Stores the turn's changes under its assistant message; returns them as cards, in order. */
export async function storeChanges(
  tx: Transaction,
  messageId: string,
  changes: readonly (CoachChange & { tool: string })[],
): Promise<CoachCard[]> {
  const cards: CoachCard[] = [];
  for (const change of changes) {
    const { rows } = await tx.execute<{ id: string }>(
      sql`insert into app.coach_changes (user_id, message_id, tool, card, rows)
          values (app.current_user_id(), ${messageId}, ${change.tool}, ${JSON.stringify(change.card)}::jsonb,
                  ${JSON.stringify(change.rows)}::jsonb)
          returning id`,
    );
    cards.push({ id: rows[0]!.id, ...change.card });
  }
  return cards;
}

/** The cards of the messages, by message id, in the order their changes were made. */
export async function cardsOf(tx: Transaction, messageIds: readonly string[]): Promise<Map<string, CoachCard[]>> {
  const cards = new Map<string, CoachCard[]>();
  if (messageIds.length === 0) return cards;
  const { rows } = await tx.execute<{ id: string; message_id: string; card: CoachCard; undone_at: string | null }>(
    sql`select id, message_id, card, to_json(undone_at)#>>'{}' as undone_at from app.coach_changes
        where message_id = any(${`{${messageIds.join(',')}}`}::uuid[]) order by created_at, id`,
  );
  for (const row of rows) {
    const list = cards.get(row.message_id) ?? [];
    list.push(cardOf(row));
    cards.set(row.message_id, list);
  }
  return cards;
}

const cardOf = (row: { id: string; card: CoachCard; undone_at: string | null }): CoachCard => ({
  ...row.card,
  id: row.id,
  ...(row.undone_at === null ? {} : { undoneAt: row.undone_at }),
});

/**
 * Undoes a change: `404` if it isn't the user's, its card unchanged if it was undone already, `409
 * coach_change_conflict` if any of its rows changed since. Takes the user's sync lock first and holds the health-data
 * consent, the order every synced writer takes (ADR-0006). `quota`: the daily AI quota, with AI configured; a workout
 * or activity that is back then queues its analysis again.
 */
export async function undoChange(tx: Transaction, id: string, quota?: number): Promise<CoachCard> {
  await tx.execute(sql`select app.sync_begin()`);
  await assertHealthDataConsent(tx);
  const { rows } = await tx.execute<{ id: string; card: CoachCard; rows: ChangedRow[]; undone_at: string | null }>(
    sql`select id, card, rows, to_json(undone_at)#>>'{}' as undone_at from app.coach_changes
        where id = ${id} for update`,
  );
  const change = rows[0];
  if (change === undefined) throw new ProblemException('not_found');
  if (change.undone_at !== null) return cardOf(change);

  // Check every row before touching any: all or nothing. A purged row can't be restored either.
  const { plans, synced } = splitPlanRows(change.rows);
  await checkPlanRows(tx, plans);
  const gone = new Set<string>();
  const entityOf = (row: ChangedRow) => ENTITIES[row.entity as SyncedEntity];
  for (const row of synced) {
    const { rows: found } = await tx.execute<{ row: SyncRow }>(
      sql`select to_jsonb(t) as row from ${tableOf(entityOf(row))} t where t.id = ${row.id} for update`,
    );
    const current = found[0]?.row;
    if (current === undefined || current.version !== row.version) throw new ProblemException('coach_change_conflict');
    if (current.deleted_at !== null) gone.add(current.id);
  }
  // Last write first, so a row a change touched twice ends at its first `before`.
  const restored = new Map<string, { row: ChangedRow; after: SyncRow }>();
  for (const row of synced.toReversed()) {
    restored.set(`${row.entity}:${row.id}`, { row, after: await restore(tx, entityOf(row), row) });
  }
  await restorePlanRows(tx, plans);
  await checkDishes(tx, change.rows);
  await checkWorkouts(tx, change.rows);
  for (const { row, after } of restored.values()) await moveOn(tx, id, row, after.version);
  for (const { row, after } of restored.values()) {
    if (row.entity === 'workout') await afterWorkoutWrite(tx, after, quota);
    else if (row.entity === 'activity') await afterActivityRestore(tx, after, gone.has(row.id) ? quota : undefined);
    else continue;
    // One the change took off the plan session it completed may complete a session anew.
    if (after.deleted_at === null && row.unlinked === true)
      await refreshCompletion(tx, { kind: row.entity, id: row.id }, true);
  }

  const { rows: done } = await tx.execute<{ undone_at: string }>(
    sql`update app.coach_changes set undone_at = now() where id = ${id}
        returning to_json(undone_at)#>>'{}' as undone_at`,
  );
  return cardOf({ ...change, undone_at: done[0]!.undone_at });
}

/** Refuses the undo if a restored portion would eat more of its dish than there is (another portion took the rest). */
async function checkDishes(tx: Transaction, rows: readonly ChangedRow[]): Promise<void> {
  const dishes = new Set<string>();
  for (const row of rows) {
    const dishId = row.entity === 'diary_entry' ? row.before?.data['dishId'] : undefined;
    if (typeof dishId === 'string') dishes.add(dishId);
  }
  for (const dishId of dishes) {
    if ((await eatenShares(tx, dishId)) > 1.0001) throw new ProblemException('coach_change_conflict');
  }
}

/**
 * Refuses the undo if it would leave a live exercise or set under a deleted workout or exercise: the user added one to
 * what the coach created, or deleted the workout or exercise the coach had removed something from.
 */
async function checkWorkouts(tx: Transaction, rows: readonly ChangedRow[]): Promise<void> {
  const ids = rows.filter((row) => row.entity.startsWith('workout')).map((row) => row.id);
  if (ids.length === 0) return;
  const touched = sql`any(${`{${ids.join(',')}}`}::uuid[])`;
  const { rows: orphans } = await tx.execute(
    sql`select from app.workout_exercises e join app.workouts w on w.id = e.workout_id
        where e.deleted_at is null and w.deleted_at is not null and (e.id = ${touched} or w.id = ${touched})
        union all
        select from app.workout_sets s join app.workout_exercises e on e.id = s.workout_exercise_id
        where s.deleted_at is null and e.deleted_at is not null and (s.id = ${touched} or e.id = ${touched})`,
  );
  if (orphans.length > 0) throw new ProblemException('coach_change_conflict');
}

/**
 * Brings what is derived from a restored activity in line: load and plan completion. One that is back queues its
 * analysis again (with `quota`), which was deleted with it; its share link stays revoked.
 */
async function afterActivityRestore(tx: Transaction, row: SyncRow, quota?: number): Promise<void> {
  await activityEntity.afterApply?.(tx, row);
  if (row.deleted_at === null && quota !== undefined) await queueAnalysisOnIngest(tx, row.id, quota);
}

/**
 * After an undo restored `row` to its state before the change (at `version` now), the older open changes that left the
 * row at that state (their recorded version is the change's `from`) are at their recorded state again: their version
 * moves on, so they can be undone in turn. A created row (no `from`) has no older change.
 */
async function moveOn(tx: Transaction, undone: string, row: ChangedRow, version: number): Promise<void> {
  if (row.from === null) return;
  const match = JSON.stringify([{ entity: row.entity, id: row.id, version: row.from }]);
  const { rows: older } = await tx.execute<{ id: string; rows: ChangedRow[] }>(
    sql`select id, rows from app.coach_changes
        where id <> ${undone} and undone_at is null and rows @> ${match}::jsonb for update`,
  );
  for (const change of older) {
    const rows = change.rows.map((r) =>
      r.entity === row.entity && r.id === row.id && r.version === row.from ? { ...r, version } : r,
    );
    await tx.execute(sql`update app.coach_changes set rows = ${JSON.stringify(rows)}::jsonb where id = ${change.id}`);
  }
}

/** Restores a row's state before the change; returns the row as it is now. */
async function restore(tx: Transaction, entity: SyncEntity, row: ChangedRow): Promise<SyncRow> {
  const deletedAt = row.before === null || row.before.deleted ? sql`coalesce(t.deleted_at, now())` : sql`null`;
  const set =
    row.before === null
      ? []
      : Object.entries(entity.columns).map(([field, column]) => {
          const values = entity.payload.parse(row.before!.data);
          return sql`${sql.identifier(column)} = ${values[field] ?? null}`;
        });
  return (await write(
    tx,
    sql`update ${tableOf(entity)} t set ${sql.join([...set, sql`deleted_at = ${deletedAt}`], sql`, `)}
        where t.id = ${row.id} returning to_jsonb(t) as row`,
  ))!;
}
