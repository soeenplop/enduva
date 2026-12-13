import { api } from '../api/client.server';
import { readClaims } from '../auth/claims';
import type { AuthSession } from '../auth/gotrue.server';
import { dropSession } from '../auth/session.server';
import type { Outcome } from './outcome';

// The strength pages' API calls (task 2.4): one mapping from HTTP statuses to outcomes for every endpoint, so each
// server function only names its request. Like the activities, a call made for another account than the one signed
// in now answers `account_changed`, and a refused session is dropped (`signed_out`).

interface ApiResponse {
  readonly status: number;
  readonly data: unknown;
  readonly headers: Headers;
}

/**
 * Runs `request` with the session's token if it belongs to `userId`, and maps the answer: `okStatus` → `map`, `401`
 * → `signed_out`, `404` → `not_found`, `412` → `conflict`, `400` → `invalid`, `403 consent_required` (health data
 * without the consent) → `consent_required`, `409 dish_portion_exceeds_remainder` → `exceeds_remainder`, anything
 * else → `unavailable`.
 */
export async function callApi<T>(
  session: AuthSession | null,
  userId: string,
  label: string,
  request: (options: ReturnType<typeof api>) => Promise<ApiResponse>,
  okStatus: number,
  map: (response: ApiResponse) => T,
): Promise<Outcome<T>> {
  if (session === null) return { ok: false, error: 'signed_out' };
  if (readClaims(session.accessToken)?.sub !== userId) return { ok: false, error: 'account_changed' };
  try {
    const res = await request(api(session.accessToken));
    if (res.status === okStatus) return { ok: true, data: map(res) };
    if (res.status === 401) {
      await dropSession();
      return { ok: false, error: 'signed_out' };
    }
    if (res.status === 404) return { ok: false, error: 'not_found' };
    if (res.status === 412) return { ok: false, error: 'conflict' };
    if (res.status === 400) return { ok: false, error: 'invalid' };
    if (res.status === 403 && (res.data as { code?: unknown } | null)?.code === 'consent_required')
      return { ok: false, error: 'consent_required' };
    if (res.status === 409 && (res.data as { code?: unknown } | null)?.code === 'dish_portion_exceeds_remainder')
      return { ok: false, error: 'exceeds_remainder' };
    console.error(`${label} failed`, res.status);
  } catch (error) {
    console.error(`${label} failed`, error);
  }
  return { ok: false, error: 'unavailable' };
}
