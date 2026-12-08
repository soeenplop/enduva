import { api } from '../api/client.server';
import { readClaims } from '../auth/claims';
import { dropSession } from '../auth/session.server';
import type { LabelScanOutcome } from './label.functions';

// The AI calls' mapping from API answers to outcomes, shared by the label scan (#472) and the meal recognition
// (task 3.8c): a call for another account answers `account_changed`, a refused session is dropped (`signed_out`), and
// the AI and consent problems get their own errors.

interface Res {
  readonly status: number;
  readonly data: unknown;
}

/** Runs an AI call for `userId` and maps the API's AI and consent problems. */
export async function callAi<T>(
  session: { accessToken: string } | null,
  userId: string,
  label: string,
  request: (options: ReturnType<typeof api>) => Promise<Res>,
  okStatus: number,
): Promise<LabelScanOutcome<T>> {
  if (session === null) return { ok: false, error: 'signed_out' };
  if (readClaims(session.accessToken)?.sub !== userId) return { ok: false, error: 'account_changed' };
  try {
    const res = await request(api(session.accessToken));
    if (res.status === okStatus) return { ok: true, data: res.data as T };
    if (res.status === 401) {
      await dropSession();
      return { ok: false, error: 'signed_out' };
    }
    const code = (res.data as { code?: unknown } | null)?.code;
    if (code === 'consent_required') return { ok: false, error: 'consent_required' };
    if (code === 'ai_consent_required') return { ok: false, error: 'ai_consent_required' };
    if (code === 'ai_quota_exceeded') return { ok: false, error: 'quota_exceeded' };
    if (code === 'rate_limited') return { ok: false, error: 'busy' };
    if (code === 'ai_unavailable') return { ok: false, error: 'not_configured' };
    if (code === 'ai_output_invalid') return { ok: false, error: 'unreadable' };
    if (code === 'unsupported_media_type') return { ok: false, error: 'not_a_photo' };
    console.error(`${label} failed`, res.status, code);
  } catch (error) {
    console.error(`${label} failed`, error);
  }
  return { ok: false, error: 'unavailable' };
}
