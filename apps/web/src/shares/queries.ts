import { queryOptions } from '@tanstack/react-query';
import { getPrivacyZones } from './privacy-zones.functions';
import { getPublicShare } from './public-share.functions';

/** User's privacy zones, keyed by account so one account's zones never render for another. */
export const privacyZonesQuery = (userId: string) =>
  queryOptions({
    queryKey: ['privacy-zones', userId],
    queryFn: () => getPrivacyZones({ data: { userId } }),
  });

/** Unauthenticated public share lookup; always fetched fresh so revocation takes effect immediately. */
export const publicShareQuery = (token: string) =>
  queryOptions({
    queryKey: ['public-share', token],
    queryFn: () => getPublicShare({ data: { token } }),
    staleTime: 0,
    gcTime: 0,
  });
