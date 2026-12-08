import type { QueryClient } from '@tanstack/react-query';
import { updateProfile } from './functions';
import { profileQuery } from './queries';

type Locale = 'de' | 'en';

/**
 * Stores a language chosen in the language switch on the signed-in user's profile too, so the profile stays the
 * source of truth (#143). Best effort: the switch still changes the page language if this fails. A concurrent edit
 * (412) is retried once against the profile it returns.
 */
export async function saveProfileLocale(
  queryClient: QueryClient,
  userId: string,
  locale: Locale,
  save: typeof updateProfile = updateProfile,
): Promise<void> {
  // A cached profile may be stale; its etag then fails with a conflict, which is retried below.
  let profile = await queryClient.ensureQueryData(profileQuery);
  for (let attempt = 0; attempt < 2; attempt++) {
    // Signed out, or another account signed in since this page rendered (another tab): leave that profile alone.
    if (profile === null || profile.me.id !== userId || profile.me.locale === locale) return;
    const saved = await save({ data: { userId, etag: profile.etag, patch: { locale } } });
    if ('profile' in saved && saved.profile !== undefined)
      queryClient.setQueryData(profileQuery.queryKey, saved.profile);
    if (saved.ok || saved.error !== 'conflict' || saved.profile === undefined) return;
    profile = saved.profile;
  }
}
