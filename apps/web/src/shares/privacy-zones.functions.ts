import {
  createPrivacyZone,
  deletePrivacyZone,
  listPrivacyZones,
  type PrivacyZone,
  type PrivacyZoneUpdate as PrivacyZoneUpdateBody,
  updatePrivacyZone,
} from '@enduva/api-client';
import { PrivacyZoneCreate, PrivacyZoneUpdate } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { api } from '../api/client.server';
import { readClaims } from '../auth/claims';
import { sessionMiddleware } from '../auth/middleware';
import { dropSession } from '../auth/session.server';

export type PrivacyZoneListOutcome = PrivacyZone[] | 'account_changed' | null;

export type PrivacyZoneCreateResult =
  | { ok: true; zone: PrivacyZone }
  | { ok: false; error: 'invalid' | 'limit_reached' | 'unavailable' | 'signed_out' | 'account_changed' };

export type PrivacyZoneUpdateResult =
  | { ok: true; zone: PrivacyZone }
  | { ok: false; error: 'invalid' | 'not_found' | 'unavailable' | 'signed_out' | 'account_changed' };

export type PrivacyZoneDeleteResult =
  | { ok: true }
  | { ok: false; error: 'not_found' | 'unavailable' | 'signed_out' | 'account_changed' };

const UserScoped = z.object({ userId: z.uuid() });
const CreateInput = z.object({ userId: z.uuid(), zone: PrivacyZoneCreate });
const UpdateInput = z.object({ userId: z.uuid(), zoneId: z.uuid(), patch: PrivacyZoneUpdate });
const DeleteInput = z.object({ userId: z.uuid(), zoneId: z.uuid() });

/** Lists the user's privacy zones, keyed to the account the page rendered for. */
export const getPrivacyZones = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UserScoped>) => UserScoped.parse(input))
  .handler(async ({ context, data: { userId } }): Promise<PrivacyZoneListOutcome> => {
    if (context.session === null) return null;
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== userId) return 'account_changed';
    const res = await listPrivacyZones(api(accessToken));
    if (res.status === 200) return res.data.items;
    if (res.status === 401) {
      await dropSession();
      return null;
    }
    console.error('GET /v1/privacy-zones failed', res.status);
    throw new Error('Privacy zones unavailable');
  });

/** Creates a circular privacy zone (`POST /v1/privacy-zones`, returns 201). */
export const addPrivacyZone = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof CreateInput>) => input)
  .handler(async ({ context, data }): Promise<PrivacyZoneCreateResult> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const input = CreateInput.safeParse(data);
    if (!input.success) return { ok: false, error: 'invalid' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== input.data.userId) return { ok: false, error: 'account_changed' };
    try {
      const res = await createPrivacyZone(input.data.zone, api(accessToken));
      if (res.status === 201) return { ok: true, zone: res.data };
      if (res.status === 401) {
        await dropSession();
        return { ok: false, error: 'signed_out' };
      }
      if (res.status === 400) return { ok: false, error: 'invalid' };
      if (res.status === 409 && res.data.code === 'privacy_zone_limit') return { ok: false, error: 'limit_reached' };
      console.error('POST /v1/privacy-zones failed', res.status, res.data.code);
    } catch (error) {
      console.error('POST /v1/privacy-zones failed', error);
    }
    return { ok: false, error: 'unavailable' };
  });

/** Updates an existing privacy zone (`PATCH /v1/privacy-zones/{id}`). */
export const editPrivacyZone = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UpdateInput>) => input)
  .handler(async ({ context, data }): Promise<PrivacyZoneUpdateResult> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const input = UpdateInput.safeParse(data);
    if (!input.success) return { ok: false, error: 'invalid' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== input.data.userId) return { ok: false, error: 'account_changed' };
    try {
      const patch = input.data.patch as PrivacyZoneUpdateBody;
      const res = await updatePrivacyZone(input.data.zoneId, patch, api(accessToken));
      if (res.status === 200) return { ok: true, zone: res.data };
      if (res.status === 401) {
        await dropSession();
        return { ok: false, error: 'signed_out' };
      }
      if (res.status === 400) return { ok: false, error: 'invalid' };
      if (res.status === 404) return { ok: false, error: 'not_found' };
      console.error('PATCH /v1/privacy-zones/{id} failed', res.status, res.data.code);
    } catch (error) {
      console.error('PATCH /v1/privacy-zones/{id} failed', error);
    }
    return { ok: false, error: 'unavailable' };
  });

/** Deletes a privacy zone (`DELETE /v1/privacy-zones/{id}`, bodyless 204 response). */
export const removePrivacyZone = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof DeleteInput>) => input)
  .handler(async ({ context, data }): Promise<PrivacyZoneDeleteResult> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const input = DeleteInput.safeParse(data);
    if (!input.success) return { ok: false, error: 'not_found' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== input.data.userId) return { ok: false, error: 'account_changed' };
    try {
      const res = await deletePrivacyZone(input.data.zoneId, api(accessToken));
      if (res.status === 204) return { ok: true };
      if (res.status === 401) {
        await dropSession();
        return { ok: false, error: 'signed_out' };
      }
      if (res.status === 404) return { ok: false, error: 'not_found' };
      console.error('DELETE /v1/privacy-zones/{id} failed', res.status, res.data.code);
    } catch (error) {
      console.error('DELETE /v1/privacy-zones/{id} failed', error);
    }
    return { ok: false, error: 'unavailable' };
  });
