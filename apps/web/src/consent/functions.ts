import { type Consent, listConsents, updateConsent } from '@enduva/api-client';
import { ConsentPurpose, consentVersions } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { readClaims } from '../auth/claims';
import { sessionMiddleware } from '../auth/middleware';
import { dropSession } from '../auth/session.server';
import { api } from '../api/client.server';

export type ConsentResult =
  | { ok: true; consent: Consent }
  | { ok: false; error: 'signed_out' | 'account_changed' | 'unavailable' };

/** The current state of every consent purpose, or null when signed out. */
export const getConsents = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .handler(async ({ context }): Promise<Consent[] | null> => {
    if (context.session === null) return null;
    const res = await listConsents(api(context.session.accessToken));
    if (res.status === 200) return res.data.consents;
    if (res.status === 401) {
      await dropSession();
      return null;
    }
    console.error('GET /v1/me/consents failed', res.status);
    throw new Error('Consents unavailable');
  });

const ConsentChange = z.object({ userId: z.uuid(), purpose: ConsentPurpose, granted: z.boolean() });

/**
 * Grants (for the current text version, the one the page shows) or withdraws one purpose for the account the page
 * was rendered for (`userId`); `account_changed` if this browser has signed in as someone else since.
 */
export const setConsent = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof ConsentChange>) => input)
  .handler(async ({ context, data }): Promise<ConsentResult> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const input = ConsentChange.safeParse(data);
    if (!input.success) return { ok: false, error: 'unavailable' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== input.data.userId) return { ok: false, error: 'account_changed' };
    const { purpose, granted } = input.data;
    try {
      const body = granted
        ? { granted, consentVersion: consentVersions[purpose], source: 'web' as const }
        : { granted, source: 'web' as const };
      const res = await updateConsent(purpose, body, api(accessToken));
      if (res.status === 200) return { ok: true, consent: res.data };
      if (res.status === 401) {
        await dropSession();
        return { ok: false, error: 'signed_out' };
      }
      console.error('PUT /v1/me/consents failed', res.status, res.data.code);
    } catch (error) {
      console.error('PUT /v1/me/consents failed', error);
    }
    return { ok: false, error: 'unavailable' };
  });
