// Ending revoked Watch sessions at Auth (ADR-0010 → Ending sessions at Auth). A Watch never sends its own token to
// our API when it is revoked, so the API stores the refresh token of the session it minted for the Watch
// (app.device_session_secrets, encrypted with APPLE_TOKEN_ENCRYPTION_KEY). Revoking the device stamps
// `end_requested_at`; this worker job then refreshes the session once (for an access token of it) and logs that out.
// Once Auth confirms the end, it deletes the secret and drops the session from the user's Auth-side mirror, under the
// account lock with a fresh read (../auth/revocation-mirror.ts). Every step is idempotent, so a failure is retried on
// the next run.
import { type Database, withWorkerScanTx, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { lockAccountStatus } from '../account-deletion/purge.js';
import { decryptToken, encryptToken } from '../apple/token-crypto.js';
import { pruneEndedSessions } from '../auth/revocation-mirror.js';
import type { SupabaseAuth } from '../auth/supabase-auth.js';
import { deviceSecretContext } from './session-secret.js';

export interface SessionEndDeps {
  readonly db: Database;
  readonly auth: Pick<SupabaseAuth, 'refresh' | 'logout' | 'getUser' | 'updateUser'>;
  readonly key: Buffer;
}

/** What happened to one session: ended (and cleaned up), or left for the next run. */
export type SessionEndOutcome = 'ended' | 'retry';

/** The stored secret can't be decrypted with the configured key: an operator has to look (wrong or rotated key). */
export class SessionSecretUnreadableError extends Error {
  override readonly name = 'SessionSecretUnreadableError';
}

interface PendingEnd {
  readonly deviceId: string;
  readonly userId: string;
}

/** Ends one requested session. Rejects on a database error or an unreadable secret. */
export async function endDeviceSession(deps: SessionEndDeps, pending: PendingEnd): Promise<SessionEndOutcome> {
  const { deviceId, userId } = pending;
  const row = await withWorkerTx(deps.db, userId, async (tx) => {
    const { rows } = await tx.execute<{ sessionId: string; ciphertext: string }>(
      sql`select auth_session_id as "sessionId", refresh_token_ciphertext as ciphertext
          from app.device_session_secrets where device_id = ${deviceId} and end_requested_at is not null`,
    );
    return rows[0];
  });
  // Gone meanwhile: another run finished it.
  if (row === undefined) return 'ended';
  const context = deviceSecretContext(deviceId);
  const token = decryptToken(deps.key, userId, context, row.ciphertext);
  if (token === undefined) throw new SessionSecretUnreadableError('a stored device session secret is unreadable');

  const refreshed = await deps.auth.refresh(token);
  if (refreshed.kind === 'unavailable') return 'retry';
  if (refreshed.kind === 'ok') {
    // The old refresh token is used up now: keep the new one, so a failed logout can be retried.
    const ciphertext = encryptToken(deps.key, userId, context, refreshed.refreshToken);
    await withWorkerTx(deps.db, userId, (tx) =>
      tx.execute(
        sql`update app.device_session_secrets set refresh_token_ciphertext = ${ciphertext}
            where device_id = ${deviceId}`,
      ),
    );
    if (!(await deps.auth.logout(refreshed.accessToken))) return 'retry';
  }
  // Auth confirmed the end (logout, or a refresh refused for good): clean up.
  await withWorkerTx(deps.db, userId, async (tx) => {
    await lockAccountStatus(tx, 'exclusive');
    await tx.execute(sql`delete from app.device_session_secrets where device_id = ${deviceId}`);
    await pruneEndedSessions(deps.auth, userId, [row.sessionId]);
  });
  return 'ended';
}

/**
 * Ends every requested Watch session, a batch per run. A failing session doesn't stop the others; `onError` gets the
 * error (no user or device ID). Resolves to the counts.
 */
export async function runSessionEnds(
  deps: SessionEndDeps,
  onError: (error: unknown) => void,
  limit = 50,
): Promise<{ ended: number; waiting: number }> {
  const { rows } = await withWorkerScanTx(deps.db, (tx) =>
    tx.execute<{ deviceId: string; userId: string }>(
      sql`select device_id as "deviceId", user_id as "userId" from app.device_session_secrets
          where end_requested_at is not null order by end_requested_at limit ${limit}`,
    ),
  );
  let ended = 0;
  let waiting = 0;
  for (const pending of rows) {
    try {
      if ((await endDeviceSession(deps, pending)) === 'ended') ended += 1;
      else waiting += 1;
    } catch (error) {
      waiting += 1;
      onError(error);
    }
  }
  return { ended, waiting };
}
