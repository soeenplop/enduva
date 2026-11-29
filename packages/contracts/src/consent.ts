import * as z from 'zod';

/**
 * Consent purposes (03-domain-model → Account). Each is a separate decision, never bundled: `health_data` is the
 * GDPR Art. 9(2)(a) consent to process health data; `ai_nutrition` and `ai_coach` are the purpose-specific AI
 * consents (02-architecture → AI). The iOS HealthKit permission is an OS-level decision of its own, not stored here.
 */
export const consentPurposes = ['health_data', 'ai_nutrition', 'ai_coach'] as const;
export const ConsentPurpose = z.enum(consentPurposes).meta({ id: 'ConsentPurpose' });
export type ConsentPurpose = z.output<typeof ConsentPurpose>;

/**
 * Current version of each consent text. The texts live in the clients (web messages, iOS string catalog) under keys
 * that end in this version. DRAFT: the texts are drafts pending owner approval (legal texts are owner-only). To change
 * a text, add it under a new version and bump the version here; the API accepts grants of the current version only.
 */
export const consentVersions = {
  health_data: '2026-11-draft',
  ai_nutrition: '2026-11-draft',
  ai_coach: '2026-11-draft',
} as const satisfies Record<ConsentPurpose, string>;

export const ConsentSource = z.enum(['web', 'ios']).meta({ id: 'ConsentSource' });
export type ConsentSource = z.output<typeof ConsentSource>;

/** One purpose's current state (`GET /v1/me/consents`, `PUT /v1/me/consents/{purpose}`). */
export const Consent = z
  .object({
    purpose: ConsentPurpose,
    granted: z.boolean(),
    /** The text version the active grant was given for; null when not granted. */
    consentVersion: z.string().nullable(),
    grantedAt: z.iso.datetime().nullable(),
    /** The version a grant must name now. A grant of an older version stays active until the user is asked again. */
    currentVersion: z.string(),
  })
  .meta({ id: 'Consent' });
export type Consent = z.output<typeof Consent>;

export const ConsentList = z.object({ consents: z.array(Consent) }).meta({ id: 'ConsentList' });
export type ConsentList = z.output<typeof ConsentList>;

/**
 * Body of `PUT /v1/me/consents/{purpose}`: grant (`granted: true` with the current text version in `consentVersion`)
 * or withdraw (`granted: false`, no version). Both are one request, so withdrawing is as easy as granting. Idempotent.
 */
export const ConsentUpdate = z
  .strictObject({
    granted: z.boolean(),
    consentVersion: z.string().min(1).max(64).optional(),
    source: ConsentSource,
  })
  .refine((update) => update.granted === (update.consentVersion !== undefined))
  .meta({ id: 'ConsentUpdate', description: '`consentVersion` is required to grant and must be absent to withdraw' });
export type ConsentUpdate = z.output<typeof ConsentUpdate>;
