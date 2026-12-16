import {
  deleteThresholdOverride,
  getThresholds,
  putThresholdOverride,
  type ThresholdOverrideUpdate as ApiThresholdOverrideUpdate,
  type Thresholds,
} from '@enduva/api-client';
import { ThresholdOverrideUpdate } from '@enduva/contracts';
import { queryOptions } from '@tanstack/react-query';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { api } from '../api/client.server';
import { readClaims } from '../auth/claims';
import { sessionMiddleware } from '../auth/middleware';
import { dropSession } from '../auth/session.server';

const ReadInput = z.object({ userId: z.uuid() });
const SaveInput = z.object({ userId: z.uuid(), validFrom: z.iso.date(), body: ThresholdOverrideUpdate });
const DeleteInput = z.object({ userId: z.uuid(), validFrom: z.iso.date() });

export type ThresholdsReadResult =
  | { readonly ok: true; readonly thresholds: Thresholds }
  | { readonly ok: false; readonly error: 'signed_out' | 'account_changed' | 'consent_required' | 'unavailable' };

export type ThresholdsSaveResult =
  | { readonly ok: true; readonly thresholds: Thresholds }
  | {
      readonly ok: false;
      readonly error: 'signed_out' | 'account_changed' | 'consent_required' | 'invalid' | 'unavailable';
    };

export type ThresholdsDeleteResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: 'signed_out' | 'account_changed' | 'not_found' | 'unavailable' };

export const fetchThresholdsSettings = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof ReadInput>) => ReadInput.parse(input))
  .handler(async ({ context, data: { userId } }): Promise<ThresholdsReadResult> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== userId) return { ok: false, error: 'account_changed' };
    const res = await getThresholds(undefined, api(accessToken));
    if (res.status === 200) return { ok: true, thresholds: res.data };
    if (res.status === 401) {
      await dropSession();
      return { ok: false, error: 'signed_out' };
    }
    if (res.status === 403) return { ok: false, error: 'consent_required' };
    return { ok: false, error: 'unavailable' };
  });

export const saveThresholdOverride = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof SaveInput>) => SaveInput.parse(input))
  .handler(async ({ context, data: { userId, validFrom, body } }): Promise<ThresholdsSaveResult> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== userId) return { ok: false, error: 'account_changed' };
    const cleanBody = Object.fromEntries(
      Object.entries(body).filter(([, value]) => value !== undefined),
    ) as ApiThresholdOverrideUpdate;
    const res = await putThresholdOverride(validFrom, cleanBody, api(accessToken));
    if (res.status === 200) return { ok: true, thresholds: res.data };
    if (res.status === 401) {
      await dropSession();
      return { ok: false, error: 'signed_out' };
    }
    if (res.status === 403) return { ok: false, error: 'consent_required' };
    if (res.status === 400) return { ok: false, error: 'invalid' };
    return { ok: false, error: 'unavailable' };
  });

export const removeThresholdOverride = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof DeleteInput>) => DeleteInput.parse(input))
  .handler(async ({ context, data: { userId, validFrom } }): Promise<ThresholdsDeleteResult> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== userId) return { ok: false, error: 'account_changed' };
    const res = await deleteThresholdOverride(validFrom, api(accessToken));
    if (res.status === 204) return { ok: true };
    if (res.status === 401) {
      await dropSession();
      return { ok: false, error: 'signed_out' };
    }
    if (res.status === 404) return { ok: false, error: 'not_found' };
    return { ok: false, error: 'unavailable' };
  });

export const thresholdsSettingsQuery = (userId: string) =>
  queryOptions({
    queryKey: ['thresholds-settings', userId],
    queryFn: () => fetchThresholdsSettings({ data: { userId } }),
  });
