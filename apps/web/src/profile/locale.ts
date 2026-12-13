import type { QueryClient } from '@tanstack/react-query';
import { viewerQuery } from '../auth/queries';
import { setLocale } from '../paraglide/runtime.js';
import { updateProfile } from './functions';
import { cacheProfile, profileGeneration } from './health-data';
import { profileQuery } from './queries';

type Locale = 'de' | 'en';

/**
 * Stores a language chosen in the language switch on the signed-in user's profile, the source of truth for the
 * language (#143). A concurrent edit (412) is retried once against the profile it returns. True when the profile now
 * has the locale, or there is no profile to keep in step (signed out); false when the save failed or another account
 * has signed in since this page rendered (another tab).
 */
export async function saveProfileLocale(
  queryClient: QueryClient,
  userId: string,
  locale: Locale,
  save: typeof updateProfile = updateProfile,
): Promise<boolean> {
  // A cached profile may be stale; its etag then fails with a conflict, which is retried below.
  let profile = await queryClient.ensureQueryData(profileQuery);
  for (let attempt = 0; attempt < 2; attempt++) {
    if (profile === null) return true;
    if (profile.me.id !== userId) return false;
    // The same locale as the column default still has to be saved once, so the profile records it as chosen.
    if (profile.me.locale === locale && profile.me.localeChosen) return true;
    const startedAt = profileGeneration();
    const saved = await save({ data: { userId, etag: profile.etag, patch: { locale } } });
    if ('profile' in saved && saved.profile !== undefined) cacheProfile(queryClient, saved.profile, startedAt);
    if (saved.ok || saved.error === 'signed_out') return true;
    if (saved.error !== 'conflict' || saved.profile === undefined) return false;
    profile = saved.profile;
  }
  return false;
}

/**
 * The language switch: for a signed-in user the locale is saved on the profile first, and only then set as the
 * page's locale (cookie and reload), so the profile and the page never disagree. False, with nothing switched, when
 * the profile couldn't be saved.
 */
export async function switchLocale(
  queryClient: QueryClient,
  locale: Locale,
  apply: (locale: Locale) => unknown = setLocale,
  save: typeof updateProfile = updateProfile,
): Promise<boolean> {
  // Only the cached viewer: public share pages never load it, and the switch never fetches it.
  const viewer = queryClient.getQueryData(viewerQuery.queryKey);
  if (viewer) {
    const saved = await saveProfileLocale(queryClient, viewer.id, locale, save).catch(() => false);
    if (!saved) return false;
  }
  await apply(locale);
  return true;
}
