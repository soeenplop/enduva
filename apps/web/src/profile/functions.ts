import {
  listDevices,
  deleteMe,
  getAppleStatus,
  getMe,
  type Me,
  type MeUpdate as MeUpdateBody,
  updateMe,
} from '@enduva/api-client';
import { MeUpdate } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { readClaims } from '../auth/claims';
import { beginAppleReauth } from '../auth/apple.server';
import { sessionMiddleware } from '../auth/middleware';
import { dropSession } from '../auth/session.server';
import { api } from '../api/client.server';

/**
 * The profile with the `ETag` that a `PATCH` must send back in `If-Match` (apps/api README, `/v1/me`), and the email
 * of the session it was read with, so the page shows the identity of the account it edits.
 */
export interface Profile {
  readonly me: Me;
  readonly etag: string;
  readonly email: string;
}

export type ProfileSave =
  | { ok: true; profile: Profile }
  | { ok: false; error: 'conflict' | 'invalid' | 'consent_required' | 'unavailable'; profile?: Profile }
  | { ok: false; error: 'signed_out' }
  | { ok: false; error: 'account_changed' };

const emailOf = (accessToken: string) => readClaims(accessToken)?.email ?? '';

async function fetchProfile(accessToken: string): Promise<Profile | null> {
  const res = await getMe({}, api(accessToken));
  if (res.status === 200) return { me: res.data, etag: res.headers.get('etag') ?? '', email: emailOf(accessToken) };
  // The API refused the session (signed out elsewhere, revoked, deleted): drop the cookie.
  if (res.status === 401) {
    await dropSession();
    return null;
  }
  console.error('GET /v1/me failed', res.status);
  throw new Error('Profile unavailable');
}

/** The signed-in user's profile, or null when signed out. */
export const getProfile = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .handler(({ context }) => (context.session === null ? null : fetchProfile(context.session.accessToken)));

const ProfileUpdate = z.object({ userId: z.uuid(), etag: z.string().min(1).max(256), patch: MeUpdate });

/**
 * Saves the changed fields if the profile is still at `etag`; on a conflict it returns the current profile. The input
 * is typed here and validated in the handler, so invalid input is an `invalid` answer instead of a thrown error.
 * `userId` is the account the form was rendered for: if this browser has signed in as someone else since (another
 * tab), nothing is written and the answer is `account_changed`.
 */
export const updateProfile = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof ProfileUpdate>) => input)
  .handler(async ({ context, data }): Promise<ProfileSave> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const input = ProfileUpdate.safeParse(data);
    if (!input.success) return { ok: false, error: 'invalid' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== input.data.userId) return { ok: false, error: 'account_changed' };
    try {
      // The parsed patch has no `undefined` values, which is what the body type means.
      const patch = input.data.patch as MeUpdateBody;
      const res = await updateMe(patch, { 'If-Match': input.data.etag }, api(accessToken));
      if (res.status === 200)
        return {
          ok: true,
          profile: { me: res.data, etag: res.headers.get('etag') ?? '', email: emailOf(accessToken) },
        };
      if (res.status === 401) {
        await dropSession();
        return { ok: false, error: 'signed_out' };
      }
      if (res.status === 412) {
        const profile = await fetchProfile(accessToken);
        return profile === null ? { ok: false, error: 'signed_out' } : { ok: false, error: 'conflict', profile };
      }
      if (res.status === 400) return { ok: false, error: 'invalid' };
      // Body data without the health-data consent (task 0.13a).
      if (res.status === 403 && res.data.code === 'consent_required') return { ok: false, error: 'consent_required' };
      console.error('PATCH /v1/me failed', res.status, res.data.code);
    } catch (error) {
      console.error('PATCH /v1/me failed', error);
    }
    return { ok: false, error: 'unavailable' };
  });

export type AccountDeletionResult =
  | { ok: true }
  | { ok: false; error: 'signed_out' | 'account_changed' | 'unavailable' };

/**
 * Deletes the account the page was rendered for (`userId`), after the user confirmed on the page. On success the API
 * has disabled the account and the session cookie is dropped; the data goes in the background. If this browser has
 * signed in as someone else since (another tab), nothing is deleted and the answer is `account_changed`.
 */
export const deleteAccount = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: { userId: string }) => input)
  .handler(async ({ context, data }): Promise<AccountDeletionResult> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== data.userId) return { ok: false, error: 'account_changed' };
    try {
      const res = await deleteMe({ confirmation: 'DELETE' }, api(accessToken));
      if (res.status === 202 || res.status === 401) await dropSession();
      if (res.status === 202) return { ok: true };
      if (res.status === 401) return { ok: false, error: 'signed_out' };
      console.error('DELETE /v1/me failed', res.status, res.data.code);
    } catch (error) {
      console.error('DELETE /v1/me failed', error);
    }
    return { ok: false, error: 'unavailable' };
  });

/** Whether the account signs in with Apple, and whether the server can revoke that on deletion (task 0.14). */
export type AppleDeletionStatus = { linked: boolean; revocable: boolean } | null;

/** Null when it can't be asked: deletion then proceeds as for any account. */
export const getAppleDeletionStatus = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .handler(async ({ context }): Promise<AppleDeletionStatus> => {
    if (context.session === null) return null;
    try {
      const res = await getAppleStatus(api(context.session.accessToken));
      if (res.status === 200) return { linked: res.data.linked, revocable: res.data.revocable };
      console.error('GET /v1/me/apple failed', res.status);
    } catch (error) {
      console.error('GET /v1/me/apple failed', error);
    }
    return null;
  });

/** Starts the Apple re-auth before deletion; the browser goes to the returned Apple URL, `/auth/apple` finishes it. */
export const startAppleReauth = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .handler(() => ({ url: beginAppleReauth() }));

export const watchLinked = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: string) => z.uuid().parse(input))
  .handler(async ({ context, data }) => {
    const session = context.session;
    if (!session || readClaims(session.accessToken)?.sub !== data) return null;
    const response = await listDevices(api(session.accessToken));
    return response.status === 200 ? response.data.items.some((device) => device.kind === 'watch') : null;
  });
