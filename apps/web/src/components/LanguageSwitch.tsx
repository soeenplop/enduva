import { useQueryClient } from '@tanstack/react-query';
import { viewerQuery } from '../auth/queries';
import { m } from '../paraglide/messages.js';
import { getLocale, locales, setLocale } from '../paraglide/runtime.js';
import { saveProfileLocale } from '../profile/locale';

/**
 * Stores the chosen locale in the locale cookie and reloads the page, which the server then renders
 * in that language. For a signed-in user it is saved on the profile first, as saving a language on the
 * profile page does.
 */
export function LanguageSwitch() {
  const queryClient = useQueryClient();
  const current = getLocale();
  async function choose(locale: (typeof locales)[number]) {
    // Only the cached viewer: public share pages never load it, and the switch never fetches it.
    const viewer = queryClient.getQueryData(viewerQuery.queryKey);
    if (viewer) await saveProfileLocale(queryClient, viewer.id, locale).catch(() => {});
    await setLocale(locale);
  }
  return (
    <ul className="flex gap-1" aria-label={m.language_switch_label()}>
      {locales.map((locale) => (
        <li key={locale}>
          <button
            type="button"
            lang={locale}
            aria-pressed={locale === current}
            className="rounded-pill px-3 py-1 text-small font-semibold text-muted hover:text-text aria-pressed:bg-primary aria-pressed:text-on-primary"
            onClick={() => void choose(locale)}
          >
            {m.language_name({}, { locale })}
          </button>
        </li>
      ))}
    </ul>
  );
}
