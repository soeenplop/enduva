import {
  type ActivityImport,
  type ActivityImportUpload,
  cancelActivityImport,
  createActivityImport,
  getActivityImport,
  listActivityImports,
  submitActivityImport,
} from '@enduva/api-client';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { api } from '../api/client.server';
import { readClaims } from '../auth/claims';
import { sessionMiddleware } from '../auth/middleware';
import { dropSession } from '../auth/session.server';

// File imports (`/v1/activity-imports`, task 1.4a): the web server holds the session and forwards create, submit,
// cancel, get and list calls to the API. The browser only ever receives the single-use signed Storage URL for
// uploading the raw file.

export type ImportList = ActivityImport[] | 'account_changed' | null;
export type ImportRead = ActivityImport | 'account_changed' | 'not_found' | null;

export type CreateImportResult =
  | { ok: true; import: ActivityImport; upload: ActivityImportUpload['upload'] }
  | { ok: false; error: 'signed_out' | 'account_changed' | 'consent_required' | 'rate_limited' | 'unavailable' };

export type SubmitImportResult =
  | { ok: true; import: ActivityImport }
  | {
      ok: false;
      error: 'signed_out' | 'account_changed' | 'consent_required' | 'not_found' | 'rate_limited' | 'unavailable';
    };

export type CancelImportResult =
  | { ok: true; import: ActivityImport }
  | { ok: false; error: 'signed_out' | 'account_changed' | 'not_found' | 'rate_limited' | 'unavailable' };

const UserInput = z.object({ userId: z.uuid() });
const CreateInput = z.object({ userId: z.uuid(), timeZone: z.string().min(1).max(64) });
const ImportIdInput = z.object({ userId: z.uuid(), importId: z.uuid() });

/** The latest 50 file imports of `userId`, newest first; null when signed out, `account_changed` on account switch. */
export const listImports = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UserInput>) => UserInput.parse(input))
  .handler(async ({ context, data }): Promise<ImportList> => {
    if (context.session === null) return null;
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== data.userId) return 'account_changed';
    const res = await listActivityImports(api(accessToken));
    if (res.status === 200) return res.data.items;
    if (res.status === 401) {
      await dropSession();
      return null;
    }
    console.error('GET /v1/activity-imports failed', res.status);
    throw new Error('Activity imports unavailable');
  });

/** The current status of one import by ID, independent of the latest-50 history window. */
export const getImport = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof ImportIdInput>) => ImportIdInput.parse(input))
  .handler(async ({ context, data }): Promise<ImportRead> => {
    if (context.session === null) return null;
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== data.userId) return 'account_changed';
    const res = await getActivityImport(data.importId, api(accessToken));
    if (res.status === 200) return res.data;
    if (res.status === 401) {
      await dropSession();
      return null;
    }
    if (res.status === 404) return 'not_found';
    console.error('GET /v1/activity-imports/:id failed', res.status);
    throw new Error('Activity import unavailable');
  });

/** Creates an import and returns its single-use signed upload URL. Requires an active health-data consent. */
export const createImport = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof CreateInput>) => input)
  .handler(async ({ context, data }): Promise<CreateImportResult> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const parsed = CreateInput.safeParse(data);
    if (!parsed.success) return { ok: false, error: 'unavailable' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== parsed.data.userId) return { ok: false, error: 'account_changed' };
    try {
      const res = await createActivityImport({ timeZone: parsed.data.timeZone }, api(accessToken));
      if (res.status === 201) return { ok: true, import: res.data.import, upload: res.data.upload };
      if (res.status === 401) {
        await dropSession();
        return { ok: false, error: 'signed_out' };
      }
      if (res.status === 403) return { ok: false, error: 'consent_required' };
      if (res.status === 429) return { ok: false, error: 'rate_limited' };
      console.error('POST /v1/activity-imports failed', res.status, res.data.code);
    } catch (error) {
      console.error('POST /v1/activity-imports failed', error);
    }
    return { ok: false, error: 'unavailable' };
  });

/** Queues an uploaded file for background parsing. Idempotent. Requires an active health-data consent. */
export const submitImport = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof ImportIdInput>) => input)
  .handler(async ({ context, data }): Promise<SubmitImportResult> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const parsed = ImportIdInput.safeParse(data);
    if (!parsed.success) return { ok: false, error: 'unavailable' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== parsed.data.userId) return { ok: false, error: 'account_changed' };
    try {
      const res = await submitActivityImport(parsed.data.importId, api(accessToken));
      if (res.status === 202) return { ok: true, import: res.data };
      if (res.status === 401) {
        await dropSession();
        return { ok: false, error: 'signed_out' };
      }
      if (res.status === 403) return { ok: false, error: 'consent_required' };
      if (res.status === 404) return { ok: false, error: 'not_found' };
      if (res.status === 429) return { ok: false, error: 'rate_limited' };
      console.error('POST /v1/activity-imports/:id/submit failed', res.status, res.data.code);
    } catch (error) {
      console.error('POST /v1/activity-imports/:id/submit failed', error);
    }
    return { ok: false, error: 'unavailable' };
  });

/** Cancels an unsubmitted import (`awaiting_upload` → `failed`/`cancelled`), freeing its open-import slot. */
export const cancelImport = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof ImportIdInput>) => input)
  .handler(async ({ context, data }): Promise<CancelImportResult> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const parsed = ImportIdInput.safeParse(data);
    if (!parsed.success) return { ok: false, error: 'unavailable' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== parsed.data.userId) return { ok: false, error: 'account_changed' };
    try {
      const res = await cancelActivityImport(parsed.data.importId, api(accessToken));
      if (res.status === 200) return { ok: true, import: res.data };
      if (res.status === 401) {
        await dropSession();
        return { ok: false, error: 'signed_out' };
      }
      if (res.status === 404) return { ok: false, error: 'not_found' };
      if (res.status === 429) return { ok: false, error: 'rate_limited' };
      console.error('POST /v1/activity-imports/:id/cancel failed', res.status, res.data.code);
    } catch (error) {
      console.error('POST /v1/activity-imports/:id/cancel failed', error);
    }
    return { ok: false, error: 'unavailable' };
  });
