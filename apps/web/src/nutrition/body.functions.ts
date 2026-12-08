import {
  type BodyMetricList,
  type BodyMetricTrend,
  createBodyMetric,
  deleteBodyMetric,
  getBodyMetricTrend,
  listBodyMetrics,
} from '@enduva/api-client';
import { BodyMetricData } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { sessionMiddleware } from '../auth/middleware';
import { callApi } from '../strength/api.server';

// Body weight over REST (task 3.3b) for the weight page (task 3.6). Health data: reads and writes without the
// `health_data` consent answer `consent_required`, a delete works without it.

const RangeInput = z.object({ userId: z.uuid(), from: z.iso.date(), to: z.iso.date() });
const MetricInput = z.object({ userId: z.uuid(), metric: BodyMetricData });
const VersionInput = z.object({ userId: z.uuid(), id: z.uuid(), version: z.int().min(1) });

/** The weights of a range, newest first. */
export const getWeights = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof RangeInput>) => RangeInput.parse(input))
  .handler(({ context, data: { userId, from, to } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/body-metrics',
      (o) => listBodyMetrics({ kind: 'weight', from, to }, o),
      200,
      (res) => res.data as BodyMetricList,
    ),
  );

/** The days of a range with a weight, with the smoothed trend. */
export const getWeightTrend = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof RangeInput>) => RangeInput.parse(input))
  .handler(({ context, data: { userId, from, to } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/body-metrics/trend',
      (o) => getBodyMetricTrend({ kind: 'weight', from, to }, o),
      200,
      (res) => res.data as BodyMetricTrend,
    ),
  );

export const addBodyMetric = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof MetricInput>) => MetricInput.parse(input))
  .handler(({ context, data: { userId, metric } }) =>
    callApi(
      context.session,
      userId,
      'POST /v1/body-metrics',
      (o) => createBodyMetric(metric as Parameters<typeof createBodyMetric>[0], o),
      201,
      () => true as const,
    ),
  );

export const removeBodyMetric = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof VersionInput>) => VersionInput.parse(input))
  .handler(({ context, data: { userId, id, version } }) =>
    callApi(
      context.session,
      userId,
      'DELETE /v1/body-metrics/{id}',
      (o) => deleteBodyMetric(id, { 'If-Match': `"${version}"` }, o),
      204,
      () => true as const,
    ),
  );
