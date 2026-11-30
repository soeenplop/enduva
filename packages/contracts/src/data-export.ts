import * as z from 'zod';

/**
 * The user's latest data export (`GET`/`POST /v1/me/export`, task 0.13c). `pending` while the server builds it,
 * `ready` while `GET /v1/me/export/download` serves it (until `expiresAt`), then `expired`. `failed`: request a new
 * one. `none`: the user never requested one.
 */
export const DataExport = z
  .object({
    status: z.enum(['none', 'pending', 'ready', 'failed', 'expired']),
    requestedAt: z.iso.datetime().nullable(),
    /** Until when the download works; set once the export is ready. */
    expiresAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'DataExport' });

export type DataExport = z.output<typeof DataExport>;
