import { readFileSync } from 'node:fs';
import { locales as sharedLocales } from '@enduva/i18n';
import { describe, expect, it } from 'vitest';
import { m } from '../src/paraglide/messages.js';
import { locales } from '../src/paraglide/runtime.js';

/** A plain message, or variants (e.g. plural forms) as a list of `{ declarations, selectors, match }`. */
type Message = string | readonly { readonly match: Readonly<Record<string, string>> }[];

const catalog = (locale: string): Record<string, Message> =>
  JSON.parse(readFileSync(new URL(`../../../packages/i18n/messages/${locale}.json`, import.meta.url), 'utf8'));
const patterns = (message: Message) =>
  typeof message === 'string' ? [message] : message.flatMap((variant) => Object.values(variant.match));

describe('messages', () => {
  it('uses the locales of @enduva/i18n', () => {
    expect([...locales].sort()).toEqual([...sharedLocales].sort());
  });

  it('has the same non-empty keys in every catalog', () => {
    const [first, ...rest] = locales.map((locale) => catalog(locale));
    const keys = Object.keys(first ?? {}).sort();
    for (const other of rest) expect(Object.keys(other).sort()).toEqual(keys);
    for (const messages of [first, ...rest])
      for (const message of Object.values(messages ?? {}))
        for (const pattern of patterns(message)) expect(pattern.trim()).not.toBe('');
  });

  // A plugin that fails to load is only a warning in Paraglide and yields empty messages (ADR-0001, pitfall 3).
  it('compiles translated messages for de and en', () => {
    expect(m.not_found_title({}, { locale: 'de' })).toBe('Seite nicht gefunden');
    expect(m.not_found_title({}, { locale: 'en' })).toBe('Page not found');
  });

  it('picks plural forms per locale', () => {
    expect(m.summary_rpe({ rpe: '7.0', count: 1 }, { locale: 'en' })).toBe('Average RPE 7.0 (1 rating)');
    expect(m.summary_rpe({ rpe: '7.0', count: 2 }, { locale: 'en' })).toBe('Average RPE 7.0 (2 ratings)');
    expect(m.summary_rpe({ rpe: '7,0', count: 1 }, { locale: 'de' })).toBe('Durchschnittlicher RPE 7,0 (1 Bewertung)');
    expect(m.summary_rpe({ rpe: '7,0', count: 0 }, { locale: 'de' })).toBe(
      'Durchschnittlicher RPE 7,0 (0 Bewertungen)',
    );
  });
});
