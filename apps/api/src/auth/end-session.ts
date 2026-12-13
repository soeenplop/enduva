// Revocations by our API (ADR-0010 → Revocations are mirrored at Auth): recorded at Auth before they commit, and the
// requesting session itself ended in our tables at once and at Auth after the commit.
import type { Database, Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { afterCommit, type IdentifiedRequest } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import { bearerToken, endSessionAtAuth } from './auth.guard.js';
import { mirrorEndedSessions } from './revocation-mirror.js';
import type { SupabaseAuth } from './supabase-auth.js';

/**
 * Records at Auth, before the revocation commits, which sessions it ends, under the account lock (exclusive, taken
 * before the device lock as everywhere). Without Auth the revocation fails with `503 auth_unavailable` and nothing
 * changes.
 */
export async function mirrorRevocation(
  auth: SupabaseAuth | undefined,
  userId: string,
  sessionIds: readonly string[],
): Promise<void> {
  if (sessionIds.length === 0) return;
  if (auth === undefined) throw new ProblemException('auth_unavailable');
  await mirrorEndedSessions(auth, userId, sessionIds).catch(() => {
    throw new ProblemException('auth_unavailable');
  });
}

/**
 * Ends the requesting session in `app.ended_sessions`, so from the commit on every token of it is refused, and after
 * the commit at Auth with its own token. Call under the exclusive account lock, after `mirrorRevocation` named it.
 */
export async function endRequestSession(
  tx: Transaction,
  request: IdentifiedRequest,
  auth: SupabaseAuth | undefined,
  db: Database,
): Promise<void> {
  const claims = request.claims;
  const sessionId = claims?.['session_id'];
  if (claims === undefined || typeof sessionId !== 'string') throw new ProblemException('unauthorized');
  await tx.execute(
    sql`insert into app.ended_sessions (session_id, user_id) values (${sessionId}::uuid, app.current_user_id())
        on conflict do nothing`,
  );
  const token = bearerToken(request);
  if (auth !== undefined && token !== undefined) afterCommit(request, () => endSessionAtAuth(auth, db, claims, token));
}
