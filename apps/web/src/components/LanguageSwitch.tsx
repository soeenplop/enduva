import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { m } from '../paraglide/messages.js';
import { getLocale, locales } from '../paraglide/runtime.js';
import { switchLocale } from '../profile/locale';

/**
 * Stores the chosen locale in the locale cookie and reloads the page, which the server then renders in that
 * language. For a signed-in user it is saved on the profile first, as saving a language on the profile page does;
 * if that fails, the language stays and an error says so.
 */
export function LanguageSwitch() {
  const queryClient = useQueryClient();
  const current = getLocale();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  async function choose(locale: (typeof locales)[number]) {
    if (locale === current) return;
    setPending(true);
    setFailed(false);
    if (await switchLocale(queryClient, locale)) return;
    setPending(false);
    setFailed(true);
  }
  return (
    <div className="flex flex-col items-end gap-1">
      <ul className="flex gap-1" aria-label={m.language_switch_label()}>
        {locales.map((locale) => (
          <li key={locale}>
            <button
              type="button"
              lang={locale}
              aria-pressed={locale === current}
              disabled={pending}
              className="rounded-pill px-3 py-1 text-small font-semibold text-muted hover:text-text aria-pressed:bg-primary aria-pressed:text-on-primary"
              onClick={() => void choose(locale)}
            >
              {m.language_name({}, { locale })}
            </button>
          </li>
        ))}
      </ul>
      {failed && (
        <p role="alert" className="text-small font-semibold text-danger">
          {m.language_switch_error()}
        </p>
      )}
    </div>
  );
}
