import { type DataExport, getDataExport, requestDataExport } from '@enduva/api-client';
import { createServerFn } from '@tanstack/react-start';
import { readClaims } from '../auth/claims';
import { sessionMiddleware } from '../auth/middleware';
import { dropSession } from '../auth/session.server';
import { apiBaseUrl } from '../config.server';

// Data export (task 0.13c): the profile page asks for the status, requests an export, and links to `/data-export`
// (src/routes/data-export.ts), which streams the ZIP from the API with this browser's session.

export type DataExportResult =
  | { ok: true; export: DataExport }
  | { ok: false; error: 'signed_out' | 'account_changed' | 'unavailable' };

const API_TIMEOUT_MS = 5_000;
const api = (accessToken: string) =>
  ({ baseUrl: apiBaseUrl(), accessToken, cache: 'no-store', signal: AbortSignal.timeout(API_TIMEOUT_MS) }) as const;

type ExportResponse =
  | { status: 200 | 202; data: DataExport }
  | { status: Exclude<number, 200 | 202>; data: { code: string } };

/**
 * Runs `call` for the account the page was rendered for (`userId`). If this browser has signed in as someone else
 * since (another tab), nothing is called and the answer is `account_changed`. Server side only (handlers).
 */
async function forAccount(
  session: { accessToken: string } | null,
  userId: string,
  method: 'GET' | 'POST',
  call: (init: ReturnType<typeof api>) => Promise<ExportResponse>,
): Promise<DataExportResult> {
  if (session === null) return { ok: false, error: 'signed_out' };
  const { accessToken } = session;
  if (readClaims(accessToken)?.sub !== userId) return { ok: false, error: 'account_changed' };
  try {
    const res = await call(api(accessToken));
    if (res.status === 200 || res.status === 202) return { ok: true, export: res.data as DataExport };
    if (res.status === 401) {
      await dropSession();
      return { ok: false, error: 'signed_out' };
    }
    console.error(`${method} /v1/me/export failed`, res.status, (res.data as { code: string }).code);
  } catch (error) {
    console.error(`${method} /v1/me/export failed`, error);
  }
  return { ok: false, error: 'unavailable' };
}

/** The status of the user's latest export. */
export const getExportStatus = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: { userId: string }) => input)
  .handler(({ context, data }) => forAccount(context.session, data.userId, 'GET', (init) => getDataExport(init)));

/** Requests an export; while one is pending the API returns that one instead. */
export const startExport = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: { userId: string }) => input)
  .handler(({ context, data }) => forAccount(context.session, data.userId, 'POST', (init) => requestDataExport(init)));
