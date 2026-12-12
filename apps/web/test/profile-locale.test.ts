import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { viewerQuery } from '../src/auth/queries';
import type { Profile, ProfileSave } from '../src/profile/functions';
import { saveProfileLocale, switchLocale } from '../src/profile/locale';
import { profileQuery } from '../src/profile/queries';

const USER = '5f0c4c1e-2a7b-4d3e-9f10-6b8a7c9d0e1f';
const OTHER = '00000000-0000-4000-8000-000000000001';
const profile = (locale: 'de' | 'en', etag: string, id = USER, localeChosen = true) =>
  ({ me: { id, locale, localeChosen }, etag, email: 'a@example.com' }) as unknown as Profile;

function setup(cached: Profile | null, answers: ProfileSave[], viewer: { id: string; email: string } | null = null) {
  const client = new QueryClient();
  client.setQueryData(profileQuery.queryKey, cached);
  client.setQueryData(viewerQuery.queryKey, viewer);
  const save = vi.fn(async (_input: { data: { userId: string; etag: string; patch: object } }) => answers.shift()!);
  return { client, save: save as unknown as Parameters<typeof saveProfileLocale>[3], calls: save.mock.calls };
}

describe('saveProfileLocale', () => {
  it('saves the chosen locale on the profile and caches the answer', async () => {
    const { client, save, calls } = setup(profile('de', '"1"'), [{ ok: true, profile: profile('en', '"2"') }]);
    expect(await saveProfileLocale(client, USER, 'en', save)).toBe(true);
    expect(calls).toEqual([[{ data: { userId: USER, etag: '"1"', patch: { locale: 'en' } } }]]);
    expect(client.getQueryData(profileQuery.queryKey)?.etag).toBe('"2"');
  });

  it('retries once against the profile a conflict returns', async () => {
    const { client, save, calls } = setup(profile('de', '"1"'), [
      { ok: false, error: 'conflict', profile: profile('de', '"3"') },
      { ok: true, profile: profile('en', '"4"') },
    ]);
    expect(await saveProfileLocale(client, USER, 'en', save)).toBe(true);
    expect(calls.map(([input]) => input.data.etag)).toEqual(['"1"', '"3"']);
    expect(client.getQueryData(profileQuery.queryKey)?.me.locale).toBe('en');
  });

  it('fails when the API is unavailable, after a second conflict or for another signed-in account', async () => {
    const unavailable = setup(profile('de', '"1"'), [{ ok: false, error: 'unavailable' }]);
    expect(await saveProfileLocale(unavailable.client, USER, 'en', unavailable.save)).toBe(false);
    const conflicts = setup(profile('de', '"1"'), [
      { ok: false, error: 'conflict', profile: profile('de', '"2"') },
      { ok: false, error: 'conflict', profile: profile('de', '"3"') },
    ]);
    expect(await saveProfileLocale(conflicts.client, USER, 'en', conflicts.save)).toBe(false);
    expect(conflicts.calls).toHaveLength(2);
    const other = setup(profile('de', '"1"', OTHER), []);
    expect(await saveProfileLocale(other.client, USER, 'en', other.save)).toBe(false);
    expect(other.calls).toEqual([]);
  });

  it('saves a locale equal to the unchosen default, so the profile records it as chosen (#517)', async () => {
    const { client, save, calls } = setup(profile('de', '"1"', USER, false), [
      { ok: true, profile: profile('de', '"2"') },
    ]);
    expect(await saveProfileLocale(client, USER, 'de', save)).toBe(true);
    expect(calls).toEqual([[{ data: { userId: USER, etag: '"1"', patch: { locale: 'de' } } }]]);
  });

  it('writes nothing when the locale is already stored or the user is signed out', async () => {
    for (const cached of [profile('en', '"1"'), null]) {
      const { client, save, calls } = setup(cached, []);
      expect(await saveProfileLocale(client, USER, 'en', save)).toBe(true);
      expect(calls).toEqual([]);
    }
  });
});

describe('switchLocale', () => {
  const viewer = { id: USER, email: 'a@example.com' };

  it('switches the page language once the profile has it', async () => {
    const { client, save } = setup(profile('de', '"1"'), [{ ok: true, profile: profile('en', '"2"') }], viewer);
    const apply = vi.fn();
    expect(await switchLocale(client, 'en', apply, save)).toBe(true);
    expect(apply).toHaveBeenCalledWith('en');
  });

  it('keeps the page language when the profile could not be saved', async () => {
    const { client, save } = setup(profile('de', '"1"'), [{ ok: false, error: 'unavailable' }], viewer);
    const apply = vi.fn();
    expect(await switchLocale(client, 'en', apply, save)).toBe(false);
    expect(apply).not.toHaveBeenCalled();
    const throwing = setup(profile('de', '"1"'), [], viewer);
    const failingSave = vi.fn(() => Promise.reject(new Error('offline')));
    expect(await switchLocale(throwing.client, 'en', apply, failingSave as never)).toBe(false);
    expect(apply).not.toHaveBeenCalled();
  });

  it('switches without a profile write when signed out', async () => {
    const { client, save, calls } = setup(null, []);
    const apply = vi.fn();
    expect(await switchLocale(client, 'de', apply, save)).toBe(true);
    expect(calls).toEqual([]);
    expect(apply).toHaveBeenCalledWith('de');
  });
});
