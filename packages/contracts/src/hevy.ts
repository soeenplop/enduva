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

/**
 * What an import drops of a Hevy routine because Enduva routines can't hold it. `custom_metric`: steps or floors of a
 * stair machine set. `folder`: the Hevy folder (imported routines are unfiled). `limits`: exercises or sets beyond
 * Enduva's 50, or a rest over an hour.
 */
export const hevyRoutineDrops = ['custom_metric', 'folder', 'limits'] as const;
export type HevyRoutineDrop = (typeof hevyRoutineDrops)[number];

const routineName = z.string().meta({ description: 'The routine’s name in Hevy' });

export const HevyRoutineImport = z
  .strictObject({
    created: z.int().min(0).meta({ description: 'Hevy routines imported as new Enduva routines' }),
    updated: z.int().min(0).meta({ description: 'Routines changed in Hevy since the last import and updated' }),
    unchanged: z.int().min(0).meta({ description: 'Routines unchanged in Hevy since the last import' }),
    skipped: z
      .array(
        z.strictObject({
          name: routineName,
          reason: z.enum(['edited', 'deleted']).meta({
            description:
              '`edited`: changed in Enduva since the last import, so the Hevy changes are not applied. `deleted`: deleted in Enduva, so it stays deleted',
          }),
        }),
      )
      .meta({ description: 'Routines changed in Hevy whose Enduva routine was left alone' }),
    dropped: z
      .array(z.strictObject({ name: routineName, features: z.array(z.enum(hevyRoutineDrops)).min(1) }))
      .meta({ description: 'Created or updated routines with Hevy features Enduva routines can’t hold' }),
  })
  .meta({ id: 'HevyRoutineImport' });
export type HevyRoutineImport = z.output<typeof HevyRoutineImport>;
