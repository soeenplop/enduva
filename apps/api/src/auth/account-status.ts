import type { Transaction, VerifiedClaims } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { lockAccountStatus } from '../account-deletion/purge.js';
import { ProblemException } from '../problem/problem.js';
import { authOf } from './session-check.js';

interface Status extends Record<string, unknown> {
  readonly device_revoked: boolean;
  readonly deleted: boolean;
  readonly ended: boolean;
  readonly refused: boolean;
  readonly has_profile: boolean;
}

/**
 * Session and account check (02-architecture → Authentication; ADR-0010 → Session check), run first in every request
 * transaction, so once a revocation by our API has committed no later request is authorised. Our own tables decide
 * first, uncached and without waiting for Auth, so neither an Auth outage nor an Auth denial can hide the wipe signal:
 *
 * - The device registered for the session is revoked, or the account's deletion was requested: `401 device_revoked`,
 *   so the client wipes its local data. The deletion log outlives the purge, which removes the device rows, so a
 *   device that was offline during the deletion still gets the wipe signal.
 * - Our API ended the session (revoke-all): `401 unauthorized`, and the session is ended at Auth again if that didn't
 *   go through yet.
 * - The account is suspended, or the token was issued before the restore cutoff: `401 unauthorized`.
 *
 * Then Supabase Auth's verdict, which the auth guard fetched (cached) before the transaction: the session or user is
 * gone or banned → `401 unauthorized`; Auth unavailable without a recent positive → `503 auth_unavailable`.
 *
 * On a user's first request their profile and settings are created with defaults (`createFirstProfile`).
 *
 * `local` skips Auth's verdict (and the cutoff, which needs the token's `iat`) for a request without the access token:
 * the meal-photo upload, whose short-lived signed link a fully checked request issued minutes before.
 */
export async function assertActiveAccount(
  tx: Transaction,
  claims: VerifiedClaims,
  mode: 'request' | 'local' = 'request',
): Promise<void> {
  const sessionId = typeof claims['session_id'] === 'string' ? claims['session_id'] : null;
  const iat = typeof claims['iat'] === 'number' ? claims['iat'] : null;
  if (sessionId === null || (iat === null && mode === 'request')) throw new ProblemException('unauthorized');
  const { rows } = await tx.execute<Status>(
    sql`select exists (select from app.devices
                       where auth_session_id = ${sessionId}::uuid and revoked_at is not null) as device_revoked,
               exists (select from app.account_deletions where user_id = app.current_user_id()) as deleted,
               exists (select from app.ended_sessions where session_id = ${sessionId}::uuid) as ended,
               exists (select from app.account_suspensions where user_id = app.current_user_id())
                 or (${iat}::bigint is not null
                     and exists (select from app.auth_cutoff where issued_after > to_timestamp(${iat}::bigint))) as refused,
               exists (select from app.profiles where user_id = app.current_user_id()) as has_profile`,
  );
  const [status] = rows;
  if (status === undefined) throw new ProblemException('unauthorized');
  if (status.device_revoked || status.deleted) throw new ProblemException('device_revoked');
  const auth = authOf(claims);
  if (status.ended) {
    if (auth?.endAtAuth !== undefined) void auth.endAtAuth();
    throw new ProblemException('unauthorized');
  }
  if (status.refused) throw new ProblemException('unauthorized');
  if (mode === 'local') {
    if (!status.has_profile) throw new ProblemException('unauthorized');
    return;
  }
  if (auth === undefined || auth.verdict.kind === 'denied') throw new ProblemException('unauthorized');
  if (auth.verdict.kind === 'unavailable') throw new ProblemException('auth_unavailable');
  if (!status.has_profile) await createFirstProfile(tx);
}

/**
 * Creates the user's profile and settings, but only if no deletion has been requested, checked **after** taking the
 * account lock (ADR-0010 → Account lock). `DELETE /v1/me`, the reconciliation and the purge take the same lock
 * exclusively, so either the profile commits first and the purge sees it, or the insert waits and sees the deletion.
 * Exclusive here too, though only reading: a first request that goes on to revoke (`revoke-all`, `DELETE /v1/me`)
 * needs it exclusive anyway, and upgrading a shared lock while a concurrent first request waits on this one's profile
 * row would deadlock. It runs once per account, so serializing first requests costs nothing.
 *
 * Raw SQL: Drizzle would list every column (as `default`), and the API may only insert `user_id` and the
 * user-editable columns (ADR-0002).
 */
export async function createFirstProfile(tx: Transaction): Promise<void> {
  await lockAccountStatus(tx, 'exclusive');
  const created = await tx.execute(
    sql`insert into app.profiles (user_id) select app.current_user_id()
        where not exists (select from app.account_deletions where user_id = app.current_user_id())
        on conflict do nothing returning user_id`,
  );
  if (created.rows.length === 0) {
    const { rows } = await tx.execute<{ present: boolean }>(
      sql`select exists (select from app.profiles where user_id = app.current_user_id()) as present`,
    );
    if (rows[0]?.present !== true) throw new ProblemException('unauthorized');
  }
  await tx.execute(
    sql`insert into app.user_settings (user_id) select user_id from app.profiles where user_id = app.current_user_id()
        on conflict do nothing`,
  );
}
