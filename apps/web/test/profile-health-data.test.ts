import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { Profile } from '../src/profile/functions';
import { cacheProfile, onHealthDataChange, profileGeneration } from '../src/profile/health-data';
import { profileQuery } from '../src/profile/queries';

const USER = '5f0c4c1e-2a7b-4d3e-9f10-6b8a7c9d0e1f';
const profile = (heightCm: number | null, etag: string) =>
  ({ me: { id: USER, heightCm }, etag, email: 'a@example.com' }) as unknown as Profile;

describe('profile reads around a health-data consent change (#516)', () => {
  it('drops a profile read that started before the withdrawal', async () => {
    const client = new QueryClient();
    client.setQueryData(profileQuery.queryKey, profile(180, '"1"'));
    let answer!: (value: Profile) => void;
    const late = client
      .fetchQuery({
        queryKey: profileQuery.queryKey,
        queryFn: () => new Promise<Profile>((resolve) => (answer = resolve)),
      })
      .catch(() => undefined);
    await onHealthDataChange(client, USER, false);
    answer(profile(180, '"1"'));
    await late;
    expect(client.getQueryData(profileQuery.queryKey)?.me.heightCm).toBeNull();
  });

  it('caches a save only while no consent change happened since it started', async () => {
    const client = new QueryClient();
    client.setQueryData(profileQuery.queryKey, profile(180, '"1"'));
    const startedAt = profileGeneration();
    await onHealthDataChange(client, USER, false);
    cacheProfile(client, profile(180, '"2"'), startedAt);
    expect(client.getQueryData(profileQuery.queryKey)).toMatchObject({ etag: '"1"', me: { heightCm: null } });
    cacheProfile(client, profile(null, '"3"'), profileGeneration());
    expect(client.getQueryData(profileQuery.queryKey)?.etag).toBe('"3"');
  });
});
