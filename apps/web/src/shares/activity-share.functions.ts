import {
  type ActivityShare,
  type ActivitySharePreview,
  deleteActivityShare,
  getActivityShare,
  previewActivityShare,
  putActivityShare,
} from '@enduva/api-client';
import { ActivityShareUpdate } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { api } from '../api/client.server';
import { visitorHeaders } from '../api/visitor.server';
import { readClaims } from '../auth/claims';
import { sessionMiddleware } from '../auth/middleware';
import { dropSession } from '../auth/session.server';

export type ActivityShareState = { status: 'shared'; share: ActivityShare } | { status: 'not_shared' };
export type ActivityShareOutcome = ActivityShareState | 'account_changed' | null;
/** Only whether the activity has a public link, for the revoke-only card (#516): no token, no settings. */
export type ActivitySharedOutcome = { shared: boolean } | 'account_changed' | null;

export type ActivitySharePreviewResult =
  | { ok: true; preview: ActivitySharePreview }
  | {
      ok: false;
      error: 'invalid' | 'consent_required' | 'not_found' | 'unavailable' | 'signed_out' | 'account_changed';
    };

export type ActivityShareSaveResult =
  | { ok: true; share: ActivityShare }
  | {
      ok: false;
      error: 'invalid' | 'consent_required' | 'not_found' | 'unavailable' | 'signed_out' | 'account_changed';
    };

export type ActivityShareRevokeResult =
  | { ok: true }
  | { ok: false; error: 'not_found' | 'unavailable' | 'signed_out' | 'account_changed' };

const ActivityScoped = z.object({ userId: z.uuid(), activityId: z.uuid() });
const ShareOptionsInput = z.object({
  userId: z.uuid(),
  activityId: z.uuid(),
  options: ActivityShareUpdate,
});

/** Reads an activity's current share state (`GET /v1/activities/{id}/share`). Works without health-data consent. */
export const getActivityShareState = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof ActivityScoped>) => ActivityScoped.parse(input))
  .handler(async ({ context, data: { userId, activityId } }): Promise<ActivityShareOutcome> => {
    if (context.session === null) return null;
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== userId) return 'account_changed';
    const res = await getActivityShare(activityId, api(accessToken));
    if (res.status === 200) return { status: 'shared', share: res.data };
    if (res.status === 404) return { status: 'not_shared' };
    if (res.status === 401) {
      await dropSession();
      return null;
    }
    console.error('GET /v1/activities/{id}/share failed', res.status);
    throw new Error('Activity share unavailable');
  });

/**
 * Whether an activity has a public share link, without the link itself: the revoke-only card shown without the
 * health-data consent needs nothing more, so the token and settings stay on the server (#516).
 */
export const getActivityShared = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof ActivityScoped>) => ActivityScoped.parse(input))
  .handler(async ({ context, data: { userId, activityId } }): Promise<ActivitySharedOutcome> => {
    if (context.session === null) return null;
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== userId) return 'account_changed';
    const res = await getActivityShare(activityId, api(accessToken));
    if (res.status === 200) return { shared: true };
    if (res.status === 404) return { shared: false };
    if (res.status === 401) {
      await dropSession();
      return null;
    }
    console.error('GET /v1/activities/{id}/share failed', res.status);
    throw new Error('Activity share unavailable');
  });

/**
 * Requests a redacted route preview before publishing (`POST /v1/activities/{id}/share/preview`).
 * Returns only surviving segments outside all privacy zones and bounds derived strictly from them.
 */
export const fetchActivitySharePreview = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof ShareOptionsInput>) => input)
  .handler(async ({ context, data }): Promise<ActivitySharePreviewResult> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const input = ShareOptionsInput.safeParse(data);
    if (!input.success) return { ok: false, error: 'invalid' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== input.data.userId) return { ok: false, error: 'account_changed' };
    try {
      const res = await previewActivityShare(input.data.activityId, input.data.options, {
        ...api(accessToken),
        headers: visitorHeaders(),
        redirect: 'error',
      });
      if (res.status === 200) return { ok: true, preview: res.data };
      if (res.status === 401) {
        await dropSession();
        return { ok: false, error: 'signed_out' };
      }
      if (res.status === 400) return { ok: false, error: 'invalid' };
      if (res.status === 403 && res.data.code === 'consent_required') return { ok: false, error: 'consent_required' };
      if (res.status === 404) return { ok: false, error: 'not_found' };
      console.error('POST /v1/activities/{id}/share/preview failed', res.status, res.data.code);
    } catch (error) {
      console.error('POST /v1/activities/{id}/share/preview failed', error);
    }
    return { ok: false, error: 'unavailable' };
  });

/** Creates or updates an explicit public share link (`PUT /v1/activities/{id}/share`). */
export const saveActivityShare = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof ShareOptionsInput>) => input)
  .handler(async ({ context, data }): Promise<ActivityShareSaveResult> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const input = ShareOptionsInput.safeParse(data);
    if (!input.success) return { ok: false, error: 'invalid' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== input.data.userId) return { ok: false, error: 'account_changed' };
    try {
      const res = await putActivityShare(input.data.activityId, input.data.options, api(accessToken));
      if (res.status === 200) return { ok: true, share: res.data };
      if (res.status === 401) {
        await dropSession();
        return { ok: false, error: 'signed_out' };
      }
      if (res.status === 400) return { ok: false, error: 'invalid' };
      if (res.status === 403 && res.data.code === 'consent_required') return { ok: false, error: 'consent_required' };
      if (res.status === 404) return { ok: false, error: 'not_found' };
      console.error('PUT /v1/activities/{id}/share failed', res.status, res.data.code);
    } catch (error) {
      console.error('PUT /v1/activities/{id}/share failed', error);
    }
    return { ok: false, error: 'unavailable' };
  });

/** Revokes an active public share link immediately (`DELETE /v1/activities/{id}/share`). Works without consent. */
export const revokeActivityShare = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof ActivityScoped>) => input)
  .handler(async ({ context, data }): Promise<ActivityShareRevokeResult> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const input = ActivityScoped.safeParse(data);
    if (!input.success) return { ok: false, error: 'not_found' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== input.data.userId) return { ok: false, error: 'account_changed' };
    try {
      const res = await deleteActivityShare(input.data.activityId, api(accessToken));
      if (res.status === 204) return { ok: true };
      if (res.status === 401) {
        await dropSession();
        return { ok: false, error: 'signed_out' };
      }
      if (res.status === 404) return { ok: false, error: 'not_found' };
      console.error('DELETE /v1/activities/{id}/share failed', res.status, res.data.code);
    } catch (error) {
      console.error('DELETE /v1/activities/{id}/share failed', error);
    }
    return { ok: false, error: 'unavailable' };
  });
