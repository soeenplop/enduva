import type { QueryClient } from '@tanstack/react-query';
import type { Profile } from './functions';
import { profileQuery } from './queries';

// Without the health-data consent the API hides body data such as the height (#516). A profile read or save that
// started before the latest consent change carries the old masking, so its answer must not land in the cache.
let generation = 0;

/** The current consent generation; a profile save takes it at its start and passes it to `cacheProfile`. */
export const profileGeneration = (): number => generation;

/** Caches a saved profile only while no consent change happened since the save started; else reads it again. */
export function cacheProfile(queryClient: QueryClient, profile: Profile, startedAt: number): void {
  if (startedAt === generation) queryClient.setQueryData(profileQuery.queryKey, profile);
  else void queryClient.invalidateQueries({ queryKey: profileQuery.queryKey });
}

/**
 * After the health-data consent of `userId` changed: drops profile reads still under way, hides the height at once
 * on a withdrawal and reads the profile again (with the ETag that goes with what it shows).
 */
export async function onHealthDataChange(queryClient: QueryClient, userId: string, granted: boolean): Promise<void> {
  generation++;
  await queryClient.cancelQueries({ queryKey: profileQuery.queryKey });
  if (!granted)
    queryClient.setQueryData(profileQuery.queryKey, (profile) =>
      profile?.me.id === userId ? { ...profile, me: { ...profile.me, heightCm: null } } : profile,
    );
  void queryClient.invalidateQueries({ queryKey: profileQuery.queryKey });
}
