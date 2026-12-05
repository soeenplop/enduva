import { queryOptions } from '@tanstack/react-query';
import { getPrivacyZones } from './privacy-zones.functions';

/** User's privacy zones, keyed by account so one account's zones never render for another. */
export const privacyZonesQuery = (userId: string) =>
  queryOptions({
    queryKey: ['privacy-zones', userId],
    queryFn: () => getPrivacyZones({ data: { userId } }),
  });
