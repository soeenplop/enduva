/** A Supabase Auth Admin API call failed. Carries the HTTP status only: never the key, the URL or the body. */
export class AuthAdminError extends Error {
  override readonly name = 'AuthAdminError';

  constructor(readonly status: number) {
    super(`Supabase Auth admin request failed with status ${status}`);
  }
}

const TIMEOUT_MS = 10_000;

/**
 * Hard-deletes a Supabase Auth user through the Admin API with the project's secret key. A `404` counts as done (so a
 * retried purge succeeds) only if Auth says `user_not_found`; any other `404`, e.g. a wrong URL, fails and the purge
 * stays pending. The key is sent in headers only and never logged.
 */
export function authUserDeleter(supabaseUrl: string, secretKey: string): (userId: string) => Promise<void> {
  return async (userId) => {
    const response = await fetch(`${supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
      headers: { apikey: secretKey, authorization: `Bearer ${secretKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ should_soft_delete: false }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.ok) {
      await response.body?.cancel();
      return;
    }
    // Reads (and so ends) the body in every case.
    const code = await errorCode(response);
    if (response.status === 404 && code === 'user_not_found') return;
    throw new AuthAdminError(response.status);
  };
}

/** The `error_code` of a Supabase Auth error body, or undefined. */
async function errorCode(response: Response): Promise<unknown> {
  try {
    const body: unknown = await response.json();
    return typeof body === 'object' && body !== null ? (body as Record<string, unknown>)['error_code'] : undefined;
  } catch {
    return undefined;
  }
}
