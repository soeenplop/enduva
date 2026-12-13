import { SupabaseAuth } from '../auth/supabase-auth.js';

export { AuthAdminError } from '../auth/supabase-auth.js';

/** Supabase Auth of the project at `supabaseUrl` (`https://<project-ref>.supabase.co`), with its secret key. */
export const supabaseAuth = (supabaseUrl: string, secretKey: string) =>
  new SupabaseAuth(`${supabaseUrl}/auth/v1`, secretKey);

/**
 * Hard-deletes a Supabase Auth user through the Admin API with the project's secret key. A `404` counts as done (so a
 * retried purge succeeds) only if Auth says `user_not_found`; any other `404`, e.g. a wrong URL, fails and the purge
 * stays pending. The key is sent in headers only and never logged.
 */
export function authUserDeleter(supabaseUrl: string, secretKey: string): (userId: string) => Promise<void> {
  const auth = supabaseAuth(supabaseUrl, secretKey);
  return (userId) => auth.deleteUser(userId);
}
