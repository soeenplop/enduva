// Error tracking in the browser (0.12e): the Sentry browser SDK with the shared privacy scrubber
// (`@enduva/error-tracking`), started once the server has sent the DSN. Off when there is none.
import { privacyOptions } from '@enduva/error-tracking';
import * as Sentry from '@sentry/browser';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';

import { viewerQuery } from '../auth/queries';
import { getErrorTrackingConfig } from './functions';

/** Read once per page load: the DSN only changes with a deploy. */
export const errorTrackingQuery = queryOptions({
  queryKey: ['error-tracking'],
  queryFn: () => getErrorTrackingConfig(),
  staleTime: Number.POSITIVE_INFINITY,
});

/** Starts the browser SDK and keeps its user ID (our internal account ID, never the email) current. */
export function ErrorTracking() {
  const dsn = useQuery(errorTrackingQuery).data?.dsn;
  const userId = useQuery(viewerQuery).data?.id;
  useEffect(() => {
    if (dsn === undefined || dsn === null || Sentry.isInitialized()) return;
    Sentry.init({
      dsn,
      environment: import.meta.env.MODE,
      // Release-health sessions aren't needed; only error events are sent.
      integrations: (defaults) => defaults.filter((integration) => integration.name !== 'BrowserSession'),
      ...privacyOptions,
    });
  }, [dsn]);
  useEffect(() => {
    if (Sentry.isInitialized()) Sentry.setUser(userId === undefined ? null : { id: userId });
  }, [dsn, userId]);
  return null;
}

/** Reports an error a route threw. A no-op while the SDK is off. */
export function reportError(error: unknown): void {
  Sentry.captureException(error);
}
