// Error tracking (0.12e): GlitchTip through the Sentry Node SDK, for the API and the worker. Off unless
// `GLITCHTIP_DSN` is set, so local development and CI send nothing. Every event passes the shared privacy
// scrubber (`@enduva/error-tracking`); there is no tracing, only error events.
import { privacyOptions } from '@enduva/error-tracking';
import * as Sentry from '@sentry/node';

export interface ErrorTrackingConfig {
  readonly dsn: string | undefined;
  readonly service: 'api' | 'worker';
  readonly environment: string;
  /** Test seam: where events go instead of the DSN's server. */
  readonly transport?: Sentry.NodeOptions['transport'];
}

/** Starts the SDK if a DSN is configured; returns whether it did. */
export function initErrorTracking({ dsn, service, environment, transport }: ErrorTrackingConfig): boolean {
  if (dsn === undefined) return false;
  Sentry.init({
    dsn,
    environment,
    initialScope: { tags: { service } },
    ...(transport === undefined ? {} : { transport }),
    ...privacyOptions,
  });
  return true;
}

export interface ErrorContext {
  /** Our internal user ID (the token's `sub`), the only user detail that is sent. */
  readonly userId?: string | undefined;
  /** The route pattern, e.g. `/v1/me`, never the URL with its IDs and query. */
  readonly route?: string | undefined;
  /** The server-generated request ID (`x-request-id`), to find the request's log lines. */
  readonly requestId?: string | undefined;
}

/**
 * Reports an unexpected error. The user and route go into this event's own scope, never the global one, so
 * concurrent requests can't mix them up. A no-op while the SDK is off.
 */
export function captureError(error: unknown, { userId, route, requestId }: ErrorContext = {}): void {
  Sentry.captureException(error, (scope) => {
    if (userId !== undefined) scope.setUser({ id: userId });
    if (route !== undefined) scope.setTag('route', route);
    if (requestId !== undefined) scope.setTag('request_id', requestId);
    return scope;
  });
}

/** Sends queued events before the process exits. */
export async function flushErrorTracking(): Promise<void> {
  await Sentry.flush(2_000);
}
