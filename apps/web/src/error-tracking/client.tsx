// Error tracking in the browser (0.12e): the Sentry browser SDK with the shared privacy scrubber
// (`@enduva/error-tracking`), started once the server has sent the DSN. Off when there is none.
import { privacyOptions } from '@enduva/error-tracking';
import * as Sentry from '@sentry/browser';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';

import { viewerQuery } from '../auth/queries';
import { getErrorTrackingConfig } from './functions';

/**
 * Same-origin path the SDK posts envelopes to instead of errors.enduva.de, which content blockers block. The web
 * server forwards them (src/routes/relay.ts). Neutral, so filter lists don't match it.
 */
export const TUNNEL_PATH = '/relay';

/** The browser SDK's options for this DSN. */
export function browserOptions(dsn: string): Sentry.BrowserOptions {
  return {
    dsn,
    tunnel: TUNNEL_PATH,
    environment: import.meta.env.MODE,
    // Release-health sessions aren't needed; only error events are sent.
    integrations: (defaults) => defaults.filter((integration) => integration.name !== 'BrowserSession'),
    ...privacyOptions,
  };
}

/** Read once per page load: the DSN only changes with a deploy. */
export const errorTrackingQuery = queryOptions({
  queryKey: ['error-tracking'],
  queryFn: () => getErrorTrackingConfig(),
  staleTime: Number.POSITIVE_INFINITY,
});

/**
 * Starts the browser SDK and keeps its user ID (our internal account ID, never the email) current. Public share pages
 * pass `anonymous`: they never look up the session, so no user ID is set there.
 */
export function ErrorTracking({ anonymous = false }: Readonly<{ anonymous?: boolean }>) {
  const dsn = useQuery(errorTrackingQuery).data?.dsn;
  const userId = useQuery({ ...viewerQuery, enabled: !anonymous }).data?.id;
  const trackedUserId = anonymous ? undefined : userId;
  useEffect(() => {
    if (dsn === undefined || dsn === null || Sentry.isInitialized()) return;
    Sentry.init(browserOptions(dsn));
  }, [dsn]);
  useEffect(() => {
    if (Sentry.isInitialized()) Sentry.setUser(trackedUserId === undefined ? null : { id: trackedUserId });
  }, [dsn, trackedUserId]);
  return null;
}

/** Reports an error a route threw. A no-op while the SDK is off. */
export function reportError(error: unknown): void {
  Sentry.captureException(error);
}
