import { getThresholds, getTrainingLoad } from '@enduva/api-client';
import { queryOptions } from '@tanstack/react-query';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { api } from '../api/client.server';
import { readClaims } from '../auth/claims';
import { sessionMiddleware } from '../auth/middleware';
import { dropSession } from '../auth/session.server';
import type { LoadView } from './model';

const Input = z.object({ userId: z.uuid(), from: z.iso.date(), to: z.iso.date() });

/**
 * `GET /v1/training-load` and `GET /v1/me/thresholds` for the range. Like the activities: null when signed out (the
 * session is dropped), `account_changed` when this browser is signed in as another account now; other failures throw.
 */
export const getLoadView = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof Input>) => Input.parse(input))
  .handler(async ({ context, data: { userId, from, to } }): Promise<LoadView | 'account_changed' | null> => {
    if (context.session === null) return null;
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== userId) return 'account_changed';
    const [load, thresholds] = await Promise.all([
      getTrainingLoad({ from, to }, api(accessToken)),
      getThresholds(undefined, api(accessToken)),
    ]);
    if (load.status === 401 || thresholds.status === 401) {
      await dropSession();
      return null;
    }
    if (load.status === 200 && thresholds.status === 200) {
      const { hrMax, hrRest, lthr, thresholdSpeedMps, cssMps } = thresholds.data.values;
      const hasThresholds = [hrMax, hrRest, lthr, thresholdSpeedMps, cssMps].some((value) => value !== null);
      return { ...load.data, estimated: thresholds.data.estimated, hasThresholds };
    }
    console.error('GET /v1/training-load or /v1/me/thresholds failed', load.status, thresholds.status);
    throw new Error('Training load unavailable');
  });

/** Polls every 5 s while a recompute is queued, so the chart settles without a reload. */
export const loadViewQuery = (userId: string, range: { from: string; to: string }) =>
  queryOptions({
    queryKey: ['training-load', userId, range.from, range.to],
    queryFn: () => getLoadView({ data: { userId, ...range } }),
    refetchInterval: (query) => (typeof query.state.data === 'object' && query.state.data?.pending ? 5_000 : false),
  });
