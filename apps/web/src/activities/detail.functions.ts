import {
  type Activity,
  type ActivityUpdate as ActivityUpdateBody,
  deleteActivity,
  getActivity,
  updateActivity,
} from '@enduva/api-client';
import { ActivityUpdate } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { api } from '../api/client.server';
import { readClaims } from '../auth/claims';
import { sessionMiddleware } from '../auth/middleware';
import { dropSession } from '../auth/session.server';
import { mapStyleUrl } from '../config.server';

/**
 * One activity with the strong `ETag` that `PATCH /v1/activities/{id}` requires in `If-Match` (ADR-0003: covers both
 * the activity's version and its stream's revision).
 */
export interface ActivityDetail {
  readonly activity: Activity;
  readonly etag: string;
}

/** `consent_required`: no active `health_data` consent, so the detail is hidden; deleting it still works. */
export type ActivityDetailOutcome = ActivityDetail | 'not_found' | 'consent_required' | 'account_changed' | null;

export type ActivitySave =
  | { ok: true; detail: ActivityDetail }
  | { ok: false; error: 'conflict'; detail: ActivityDetail }
  | {
      ok: false;
      error: 'invalid' | 'consent_required' | 'not_found' | 'unavailable' | 'signed_out' | 'account_changed';
    };

export type ActivityDeleteResult =
  | { ok: true }
  | { ok: false; error: 'signed_out' | 'account_changed' | 'not_found' | 'unavailable' };

const DetailInput = z.object({ userId: z.uuid(), activityId: z.string().min(1).max(128) });
const UpdateInput = z.object({
  userId: z.uuid(),
  activityId: z.uuid(),
  etag: z.string().min(1).max(256),
  patch: ActivityUpdate,
});
const DeleteInput = z.object({ userId: z.uuid(), activityId: z.uuid() });

async function fetchDetail(
  accessToken: string,
  activityId: string,
): Promise<ActivityDetail | 'not_found' | 'consent_required' | null> {
  const res = await getActivity(activityId, api(accessToken));
  if (res.status === 200) return { activity: res.data, etag: res.headers.get('etag') ?? '' };
  if (res.status === 404) return 'not_found';
  if (res.status === 403 && res.data.code === 'consent_required') return 'consent_required';
  if (res.status === 401) {
    await dropSession();
    return null;
  }
  console.error('GET /v1/activities/{id} failed', res.status);
  throw new Error('Activity unavailable');
}

/** First-party MapLibre style URL (`ENDUVA_MAP_STYLE_URL`), read at runtime so one image serves every environment. */
export const getMapConfig = createServerFn({ method: 'GET' }).handler(() => ({
  styleUrl: mapStyleUrl(),
}));

/** One activity with its laps and derived stream data, or `'not_found'` / `'account_changed'` / `null` (signed out). */
export const getActivityDetail = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof DetailInput>) => DetailInput.parse(input))
  .handler(async ({ context, data: { userId, activityId } }): Promise<ActivityDetailOutcome> => {
    if (context.session === null) return null;
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== userId) return 'account_changed';
    if (!z.uuid().safeParse(activityId).success) return 'not_found';
    return fetchDetail(accessToken, activityId);
  });

/**
 * Saves changed metadata fields if the activity is still at `etag`; on `412` returns the latest version so the user
 * can review and save again. Needs an active `health_data` consent (`403 consent_required`).
 */
export const updateActivityDetail = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UpdateInput>) => input)
  .handler(async ({ context, data }): Promise<ActivitySave> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const input = UpdateInput.safeParse(data);
    if (!input.success) return { ok: false, error: 'invalid' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== input.data.userId) return { ok: false, error: 'account_changed' };
    try {
      const patch = input.data.patch as ActivityUpdateBody;
      const res = await updateActivity(input.data.activityId, patch, { 'If-Match': input.data.etag }, api(accessToken));
      if (res.status === 200) return { ok: true, detail: { activity: res.data, etag: res.headers.get('etag') ?? '' } };
      if (res.status === 401) {
        await dropSession();
        return { ok: false, error: 'signed_out' };
      }
      if (res.status === 404) return { ok: false, error: 'not_found' };
      if (res.status === 412) {
        const latest = await fetchDetail(accessToken, input.data.activityId);
        if (latest === null) return { ok: false, error: 'signed_out' };
        if (latest === 'not_found' || latest === 'consent_required') return { ok: false, error: latest };
        return { ok: false, error: 'conflict', detail: latest };
      }
      if (res.status === 400) return { ok: false, error: 'invalid' };
      if (res.status === 403 && res.data.code === 'consent_required') return { ok: false, error: 'consent_required' };
      console.error('PATCH /v1/activities/{id} failed', res.status, res.data.code);
    } catch (error) {
      console.error('PATCH /v1/activities/{id} failed', error);
    }
    return { ok: false, error: 'unavailable' };
  });

/** Deletes the activity (tombstone synced to devices, ADR-0004). Works without health-data consent. */
export const deleteActivityDetail = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof DeleteInput>) => input)
  .handler(async ({ context, data }): Promise<ActivityDeleteResult> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const input = DeleteInput.safeParse(data);
    if (!input.success) return { ok: false, error: 'not_found' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== input.data.userId) return { ok: false, error: 'account_changed' };
    try {
      const res = await deleteActivity(input.data.activityId, api(accessToken));
      if (res.status === 204) return { ok: true };
      if (res.status === 401) {
        await dropSession();
        return { ok: false, error: 'signed_out' };
      }
      if (res.status === 404) return { ok: false, error: 'not_found' };
      console.error('DELETE /v1/activities/{id} failed', res.status, res.data.code);
    } catch (error) {
      console.error('DELETE /v1/activities/{id} failed', error);
    }
    return { ok: false, error: 'unavailable' };
  });
