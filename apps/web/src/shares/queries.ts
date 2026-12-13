import { queryOptions } from '@tanstack/react-query';
import { getActivityShared, getActivityShareState } from './activity-share.functions';
import { getPrivacyZones } from './privacy-zones.functions';
import { getPublicShare } from './public-share.functions';

/** User's privacy zones, keyed by account so one account's zones never render for another. */
export const privacyZonesQuery = (userId: string) =>
  queryOptions({
    queryKey: ['privacy-zones', userId],
    queryFn: () => getPrivacyZones({ data: { userId } }),
  });

/** Active public share state for one activity, keyed by account and activity ID. */
export const activityShareQuery = (userId: string, activityId: string) =>
  queryOptions({
    queryKey: ['activities', userId, 'share', activityId],
    queryFn: () => getActivityShareState({ data: { userId, activityId } }),
  });

/** Only whether one activity has a public share link (#516), keyed by account and activity ID. */
export const activitySharedQuery = (userId: string, activityId: string) =>
  queryOptions({
    queryKey: ['activities', userId, 'shared', activityId],
    queryFn: () => getActivityShared({ data: { userId, activityId } }),
  });

/** Unauthenticated public share lookup; always fetched fresh so revocation takes effect immediately. */
export const publicShareQuery = (token: string) =>
  queryOptions({
    queryKey: ['public-share', token],
    queryFn: () => getPublicShare({ data: { token } }),
    staleTime: 0,
    gcTime: 0,
  });
