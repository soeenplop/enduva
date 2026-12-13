// The Auth-side records of revocations and deletions (ADR-0010 → Ending sessions at Auth, Restores). A restore of our
// database doesn't touch Supabase Auth, so what must survive one is written to the user's `app_metadata` there before
// the revoking transaction commits. Every writer holds the user's account lock (`lockAccountStatus`, exclusive) and
// reads the user afresh before it writes, so two writers never overwrite each other's entries.
import type { AuthUser, SupabaseAuth } from './supabase-auth.js';

/** Session IDs our API revoked whose end Auth hasn't confirmed yet. */
export const ENDED_SESSIONS_KEY = 'enduva_ended_sessions';
/** When the account's deletion was requested (ISO time). */
export const DELETION_REQUESTED_KEY = 'enduva_deletion_requested_at';

/** Far enough to never run out; Auth takes Go durations. */
const PERMANENT_BAN = '876000h';

/** The Auth admin calls the mirror needs. */
export type MirrorAuth = Pick<SupabaseAuth, 'getUser' | 'updateUser'>;

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The revoked sessions mirrored for the user (well-formed IDs only). */
export function mirroredSessions(user: AuthUser): string[] {
  const value = user.appMetadata[ENDED_SESSIONS_KEY];
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string' && uuidPattern.test(id)) : [];
}

/** Whether the user is marked for deletion at Auth. */
export function deletionRequested(user: AuthUser): boolean {
  return typeof user.appMetadata[DELETION_REQUESTED_KEY] === 'string';
}

async function freshUser(auth: MirrorAuth, userId: string): Promise<AuthUser | undefined> {
  const user = await auth.getUser(userId);
  return user === 'not_found' ? undefined : user;
}

/** Adds sessions to the user's mirror. Call under the account lock, before the revocation commits. */
export async function mirrorEndedSessions(
  auth: MirrorAuth,
  userId: string,
  sessionIds: readonly string[],
): Promise<void> {
  if (sessionIds.length === 0) return;
  const user = await freshUser(auth, userId);
  // A user Auth no longer has has no session left to end.
  if (user === undefined) return;
  const current = mirroredSessions(user);
  const next = [...new Set([...current, ...sessionIds])];
  if (next.length === current.length) return;
  await auth.updateUser(userId, { app_metadata: { [ENDED_SESSIONS_KEY]: next } });
}

/** Removes sessions whose end Auth confirmed. Call under the account lock. */
export async function pruneEndedSessions(
  auth: MirrorAuth,
  userId: string,
  sessionIds: readonly string[],
): Promise<void> {
  const user = await freshUser(auth, userId);
  if (user === undefined) return;
  const current = mirroredSessions(user);
  const next = current.filter((id) => !sessionIds.includes(id));
  if (next.length === current.length) return;
  await auth.updateUser(userId, { app_metadata: { [ENDED_SESSIONS_KEY]: next } });
}

/**
 * Marks the account for deletion at Auth and bans it, so Auth refuses its refresh tokens and sessions at once. Call
 * under the account lock, before the deletion commits.
 */
export async function markDeletionAtAuth(auth: MirrorAuth, userId: string, at: Date): Promise<void> {
  await auth.updateUser(userId, {
    ban_duration: PERMANENT_BAN,
    app_metadata: { [DELETION_REQUESTED_KEY]: at.toISOString() },
  });
}

/** Bans the account at Auth (operator suspension). */
export async function banAtAuth(auth: MirrorAuth, userId: string): Promise<void> {
  await auth.updateUser(userId, { ban_duration: PERMANENT_BAN });
}
