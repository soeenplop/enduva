import * as z from 'zod';

// Body metrics (task 3.3b, 03-domain-model → Body). `BodyMetricData` is the synced entity `body_metric` (ADR-0004): a
// weight, body fat percentage or circumference, entered by hand or imported from HealthKit. The value lists and
// ranges match the database checks (packages/db/src/schema/body.ts).

export const bodyMetricKinds = ['weight', 'body_fat', 'waist', 'hip', 'chest', 'neck', 'upper_arm', 'thigh'] as const;
export const BodyMetricKind = z.enum(bodyMetricKinds).meta({
  id: 'BodyMetricKind',
  description: '`weight` in kg, `body_fat` in percent, the circumferences in cm',
});
export type BodyMetricKind = z.output<typeof BodyMetricKind>;

/** The allowed value range of each kind, inclusive. */
export const BODY_METRIC_RANGES: Readonly<Record<BodyMetricKind, readonly [number, number]>> = {
  weight: [20, 400],
  body_fat: [1, 75],
  waist: [10, 300],
  hip: [10, 300],
  chest: [10, 300],
  neck: [10, 300],
  upper_arm: [10, 300],
  thigh: [10, 300],
};

export const BodyMetricSource = z.enum(['manual', 'healthkit']).meta({ id: 'BodyMetricSource' });
export type BodyMetricSource = z.output<typeof BodyMetricSource>;

export const BodyMetricData = z
  .strictObject({
    kind: BodyMetricKind,
    value: z.number().min(1).max(400).meta({ description: 'In the kind’s unit and range' }),
    measuredAt: z.iso.datetime({ offset: true }),
    timeZone: z
      .string()
      .min(1)
      .max(64)
      .meta({ description: 'IANA time zone of the measurement', example: 'Europe/Berlin' }),
    source: BodyMetricSource,
    externalId: z.string().min(1).max(200).toLowerCase().nullable().default(null).meta({
      description:
        'The HealthKit sample UUID, required for `healthkit` and null for `manual`, stored in lower case. One value per sample, also after a delete: a second one is rejected. The source and sample id are fixed at create.',
    }),
  })
  .refine(({ kind, value }) => value >= BODY_METRIC_RANGES[kind][0] && value <= BODY_METRIC_RANGES[kind][1], {
    message: 'Value out of range for its kind',
  })
  .refine(({ source, externalId }) => (source === 'healthkit') === (externalId !== null), {
    message: 'A HealthKit value needs externalId, a manual one has none',
  })
  .meta({ id: 'BodyMetricData' });
export type BodyMetricData = z.output<typeof BodyMetricData>;

// REST (task 3.3b): the web reads and edits body metrics here; devices sync them. Health data: every read and write
// needs the `health_data` consent, a delete doesn't.

const day = z.iso.date();

/** Longest range of the body metric list and trend, in days. */
export const BODY_METRICS_MAX_DAYS = 731;

const range = {
  from: day.meta({ description: 'First local day (inclusive)' }),
  to: day.meta({
    description: `Last local day (inclusive), at most ${BODY_METRICS_MAX_DAYS - 1} days after \`from\` (${BODY_METRICS_MAX_DAYS} days in all)`,
  }),
};
const validRange = ({ from, to }: { from: string; to: string }) =>
  from <= to && Date.parse(to) - Date.parse(from) < BODY_METRICS_MAX_DAYS * 86_400_000;

export const BodyMetric = z
  .object({ id: z.uuid(), version: z.int().min(1), ...BodyMetricData.shape })
  .meta({ id: 'BodyMetric' });
export type BodyMetric = z.output<typeof BodyMetric>;

export const BodyMetricListQuery = z
  .strictObject({ kind: BodyMetricKind.optional().meta({ description: 'Only this kind' }), ...range })
  .refine(validRange, 'Invalid range');
export type BodyMetricListQuery = z.output<typeof BodyMetricListQuery>;

export const BodyMetricList = z
  .object({ items: z.array(BodyMetric).meta({ description: 'Newest first' }) })
  .meta({ id: 'BodyMetricList' });
export type BodyMetricList = z.output<typeof BodyMetricList>;

export const BodyMetricTrendQuery = z
  .strictObject({ kind: BodyMetricKind, ...range })
  .refine(validRange, 'Invalid range');
export type BodyMetricTrendQuery = z.output<typeof BodyMetricTrendQuery>;

export const BodyMetricTrendDay = z
  .object({
    date: day,
    value: z.number().meta({ description: 'The mean of the day’s values' }),
    trend: z.number().meta({ description: 'The smoothed value on this day' }),
  })
  .meta({ id: 'BodyMetricTrendDay' });

/** `GET /v1/body-metrics/trend`: the days of the range that have a value, with the smoothed series. */
export const BodyMetricTrend = z
  .object({
    kind: BodyMetricKind,
    days: z.array(BodyMetricTrendDay).meta({
      description:
        'Oldest first. The trend is a time-weighted exponential moving average (10 % per daily value) that also counts values up to 90 days before `from`',
    }),
  })
  .meta({ id: 'BodyMetricTrend' });
export type BodyMetricTrend = z.output<typeof BodyMetricTrend>;
