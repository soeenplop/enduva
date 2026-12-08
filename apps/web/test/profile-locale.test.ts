import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import type { Profile, ProfileSave } from '../src/profile/functions';
import { saveProfileLocale } from '../src/profile/locale';
import { profileQuery } from '../src/profile/queries';

const USER = '5f0c4c1e-2a7b-4d3e-9f10-6b8a7c9d0e1f';
const profile = (locale: 'de' | 'en', etag: string, id = USER) =>
  ({ me: { id, locale }, etag, email: 'a@example.com' }) as unknown as Profile;

function setup(cached: Profile | null, answers: ProfileSave[]) {
  const client = new QueryClient();
  client.setQueryData(profileQuery.queryKey, cached);
  const save = vi.fn(async (_input: { data: { userId: string; etag: string; patch: object } }) => answers.shift()!);
  return { client, save: save as unknown as Parameters<typeof saveProfileLocale>[3], calls: save.mock.calls };
}

describe('saveProfileLocale', () => {
  it('saves the chosen locale on the profile and caches the answer', async () => {
    const { client, save, calls } = setup(profile('de', '"1"'), [{ ok: true, profile: profile('en', '"2"') }]);
    await saveProfileLocale(client, USER, 'en', save);
    expect(calls).toEqual([[{ data: { userId: USER, etag: '"1"', patch: { locale: 'en' } } }]]);
    expect(client.getQueryData(profileQuery.queryKey)?.etag).toBe('"2"');
  });

  it('retries once against the profile a conflict returns', async () => {
    const { client, save, calls } = setup(profile('de', '"1"'), [
      { ok: false, error: 'conflict', profile: profile('de', '"3"') },
      { ok: true, profile: profile('en', '"4"') },
    ]);
    await saveProfileLocale(client, USER, 'en', save);
    expect(calls.map(([input]) => input.data.etag)).toEqual(['"1"', '"3"']);
    expect(client.getQueryData(profileQuery.queryKey)?.me.locale).toBe('en');
  });

  it('writes nothing when the locale is already stored, signed out or another account is signed in', async () => {
    for (const cached of [profile('en', '"1"'), null, profile('de', '"1"', '00000000-0000-4000-8000-000000000001')]) {
      const { client, save, calls } = setup(cached, []);
      await saveProfileLocale(client, USER, 'en', save);
      expect(calls).toEqual([]);
    }
  });
});
