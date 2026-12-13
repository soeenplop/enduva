// Reconciling the database with Supabase Auth (ADR-0010 → Restores, Deletions at Auth). Auth outlives a restore of
// our database, so after one (and on every run, to catch anything missed) the worker brings back from Auth:
//
// - deletions: users marked for deletion at Auth (`DELETE /v1/me` marks them before it commits), and active accounts
//   whose Auth user is gone (deleted in the dashboard, or a purge restored away). Both get the deletion marker, from
//   which the purge (./purge.ts) takes over. A user counts as gone only if Auth answers `user_not_found` for that ID.
// - revoked sessions: the session IDs mirrored in `app_metadata` are recorded as ended and their devices revoked.
//
// A mass-deletion guard stops the run before it records any gone user if more than 5 accounts and more than 10% of
// them look gone: a wrong Auth URL or project must not delete everyone. A few gone accounts (a small system, a
// dashboard deletion) pass. An operator confirms a larger count (`account-admin reconcile --confirm-count <n>`).
import { type Database, withWorkerScanTx, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { deletionRequested, mirroredSessions } from '../auth/revocation-mirror.js';
import type { SupabaseAuth } from '../auth/supabase-auth.js';
import { lockAccountStatus } from './purge.js';
import { ensureDeletionMarker } from './reconcile.js';

export type ReconcileAuth = Pick<SupabaseAuth, 'allUsers' | 'getUser'>;

/** More gone accounts than the guard allows: nothing was recorded for them. */
export class MassDeletionError extends Error {
  override readonly name = 'MassDeletionError';

  constructor(readonly count: number) {
    super(`${count} accounts have no Auth user; confirm the count to record their deletion`);
  }
}

export interface ReconcileOptions {
  /** The operator's confirmation: the run records the gone accounts only if exactly this many are found. */
  readonly confirmCount?: number;
}

export interface ReconcileResult {
  /** Deletion markers recorded for users marked at Auth. */
  readonly marked: number;
  /** Deletion markers recorded for accounts whose Auth user is gone. */
  readonly gone: number;
  /** Accounts whose mirrored sessions were applied. */
  readonly sessions: number;
}

const MAX_GONE = 5;
const MAX_GONE_SHARE = 0.1;

/** Whether `count` gone accounts out of `total` trip the guard: more than 5, and more than 10% of them. */
export function tripsMassGuard(count: number, total: number): boolean {
  return count > MAX_GONE && count > total * MAX_GONE_SHARE;
}

/** Records the mirrored sessions as ended and revokes their devices. Resolves to whether anything changed. */
async function applyMirror(db: Database, userId: string, sessionIds: readonly string[]): Promise<boolean> {
  return withWorkerTx(db, userId, async (tx) => {
    await lockAccountStatus(tx, 'exclusive');
    const ids = sql`array[${sql.join(
      sessionIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )}]`;
    // Only for an account the database has: a restore may predate its profile.
    const inserted = await tx.execute(
      sql`insert into app.ended_sessions (session_id, user_id)
          select s, app.current_user_id() from unnest(${ids}) s
          where exists (select from app.profiles where user_id = app.current_user_id())
          on conflict do nothing returning session_id`,
    );
    const revoked = await tx.execute(
      sql`update app.devices set revoked_at = now()
          where auth_session_id = any(${ids}) and revoked_at is null returning id`,
    );
    return inserted.rows.length > 0 || revoked.rows.length > 0;
  });
}

/** One reconciliation run. Rejects on an Auth or database error, or with `MassDeletionError`. */
export async function reconcileFromAuth(
  db: Database,
  auth: ReconcileAuth,
  options: ReconcileOptions = {},
): Promise<ReconcileResult> {
  // Read before listing Auth: an account created meanwhile isn't in this list, so it can't look gone.
  const { rows } = await withWorkerScanTx(db, (tx) =>
    tx.execute<{ id: string }>(sql`select app.active_account_user_ids() as id`),
  );
  const active = rows.map((row) => row.id);

  const atAuth = new Set<string>();
  let marked = 0;
  let sessions = 0;
  for await (const user of auth.allUsers()) {
    atAuth.add(user.id);
    if (deletionRequested(user)) {
      if (await ensureDeletionMarker(db, user.id)) marked += 1;
      continue;
    }
    const ended = mirroredSessions(user);
    if (ended.length > 0 && (await applyMirror(db, user.id, ended))) sessions += 1;
  }

  // Missing from the list isn't enough: each one must be `user_not_found` by ID.
  const gone: string[] = [];
  for (const id of active) {
    if (atAuth.has(id)) continue;
    if ((await auth.getUser(id)) === 'not_found') gone.push(id);
  }
  if (tripsMassGuard(gone.length, active.length) && options.confirmCount !== gone.length)
    throw new MassDeletionError(gone.length);
  let goneMarked = 0;
  for (const id of gone) if (await ensureDeletionMarker(db, id)) goneMarked += 1;
  return { marked, gone: goneMarked, sessions };
}
