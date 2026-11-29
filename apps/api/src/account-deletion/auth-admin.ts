/** A Supabase Auth Admin API call failed. Carries the HTTP status only: never the key, the URL or the body. */
export class AuthAdminError extends Error {
  override readonly name = 'AuthAdminError';

  constructor(readonly status: number) {
    super(`Supabase Auth admin request failed with status ${status}`);
  }
}

const TIMEOUT_MS = 10_000;

/**
 * Hard-deletes a Supabase Auth user through the Admin API with the project's secret key. `404` counts as done, so a
 * retried purge succeeds. The key is sent in headers only and never logged.
 */
export function authUserDeleter(supabaseUrl: string, secretKey: string): (userId: string) => Promise<void> {
  return async (userId) => {
    const response = await fetch(`${supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
      headers: { apikey: secretKey, authorization: `Bearer ${secretKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ should_soft_delete: false }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await response.body?.cancel();
    if (!response.ok && response.status !== 404) throw new AuthAdminError(response.status);
  };
}
