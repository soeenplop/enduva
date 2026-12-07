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
    externalId: z.string().min(1).max(200).nullable().default(null).meta({
      description:
        'The HealthKit sample UUID, required for `healthkit` and null for `manual`. One value per sample, also after a delete: a second one is rejected.',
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
