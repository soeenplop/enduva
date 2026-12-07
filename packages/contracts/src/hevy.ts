import * as z from 'zod';

// Hevy sync (#293). The user connects their Hevy account with their personal Hevy API key (Hevy Pro); the server keeps
// it encrypted and never returns it. Workouts are imported in the background, and a webhook the user adds in Hevy's
// developer settings triggers a sync whenever they save a workout.

export const HevyConnect = z
  .strictObject({
    apiKey: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .meta({ description: 'The personal API key from Hevy’s developer settings. Never returned' }),
  })
  .meta({ id: 'HevyConnect' });
export type HevyConnect = z.output<typeof HevyConnect>;

/**
 * `invalid_key`: Hevy refused the key (revoked, or Hevy Pro ended): connect again with a new one. `unavailable`: Hevy
 * couldn't be reached or limited us; retried automatically. `internal_error`: anything else.
 */
export const hevySyncErrors = ['invalid_key', 'unavailable', 'internal_error'] as const;
export type HevySyncError = (typeof hevySyncErrors)[number];

export const HevyStatus = z
  .strictObject({
    connected: z.boolean(),
    importedAt: z.iso
      .datetime()
      .nullable()
      .meta({ description: 'When the initial import finished. Null while connected and importing' }),
    syncedAt: z.iso.datetime().nullable().meta({ description: 'When the last sync finished' }),
    // An inline enum: a nullable `$ref` renders as `anyOf`, which the Swift generator drops.
    syncError: z
      .enum(hevySyncErrors)
      .nullable()
      .meta({ description: 'Why the last sync failed. Null after a successful one' }),
    consentRequired: z.boolean().meta({
      description: 'Connected, but the user has no active `health_data` consent: nothing syncs until it is granted',
    }),
    webhookUrl: z
      .url()
      .nullable()
      .meta({ description: 'The URL to enter as webhook URL in Hevy. Null if not connected' }),
  })
  .meta({ id: 'HevyStatus' });
export type HevyStatus = z.output<typeof HevyStatus>;

export const HevyConnection = z
  .strictObject({
    ...HevyStatus.shape,
    webhookAuthorization: z.string().meta({
      description:
        'The value to enter as the webhook’s `Authorization` header in Hevy. Shown only here: a new one replaces it',
    }),
  })
  .meta({ id: 'HevyConnection' });
export type HevyConnection = z.output<typeof HevyConnection>;
