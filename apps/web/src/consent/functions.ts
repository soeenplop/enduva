import { type Consent, listConsents, updateConsent } from '@enduva/api-client';
import { ConsentPurpose } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { api } from '../api/client.server';
import { readClaims } from '../auth/claims';
import { sessionMiddleware } from '../auth/middleware';
import { dropSession } from '../auth/session.server';

/** The consents of the account the page shows; `account_changed` if this browser is signed in as another one now. */
export type ConsentList = Consent[] | 'account_changed' | null;

export type ConsentResult =
  | { ok: true; consent: Consent }
  | { ok: false; error: 'signed_out' | 'account_changed' | 'outdated' | 'unavailable' };

const ConsentRead = z.object({ userId: z.uuid() });

/**
 * The current state of every consent purpose of `userId`, or null when signed out. Only for the session's own
 * account, so a cached list always belongs to the account it is keyed by (queries.ts).
 */
export const getConsents = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof ConsentRead>) => ConsentRead.parse(input))
  .handler(async ({ context, data }): Promise<ConsentList> => {
    if (context.session === null) return null;
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== data.userId) return 'account_changed';
    const res = await listConsents(api(accessToken));
    if (res.status === 200) return res.data.consents;
    if (res.status === 401) {
      await dropSession();
      return null;
    }
    console.error('GET /v1/me/consents failed', res.status);
    throw new Error('Consents unavailable');
  });

const ConsentChange = z.union([
  z.object({ userId: z.uuid(), purpose: ConsentPurpose, granted: z.literal(true), consentVersion: z.string().min(1) }),
  z.object({ userId: z.uuid(), purpose: ConsentPurpose, granted: z.literal(false) }),
]);

/**
 * Grants or withdraws one purpose for the account the page was rendered for (`userId`); `account_changed` if this
 * browser has signed in as someone else since. A grant names the text version the page showed; the API takes only
 * the current one (`outdated` otherwise). A withdrawal needs no version.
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
    const change = input.data;
    try {
      const body = change.granted
        ? { granted: true, consentVersion: change.consentVersion, source: 'web' as const }
        : { granted: false, source: 'web' as const };
      const res = await updateConsent(change.purpose, body, api(accessToken));
      if (res.status === 200) return { ok: true, consent: res.data };
      if (res.status === 401) {
        await dropSession();
        return { ok: false, error: 'signed_out' };
      }
      if (res.status === 409) return { ok: false, error: 'outdated' };
      console.error('PUT /v1/me/consents failed', res.status, res.data.code);
    } catch (error) {
      console.error('PUT /v1/me/consents failed', error);
    }
    return { ok: false, error: 'unavailable' };
  });
