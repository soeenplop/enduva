import * as z from 'zod';

// VO2max (task 1.13). `Vo2maxReadingData` is the synced entity `vo2max_reading` (ADR-0004): a device value, e.g. an
// Apple Health `vo2Max` sample. The server's own estimates are not synced; the trend labels each day's source.

const day = z.iso.date();
const vo2max = z.number().min(10).max(100);

export const vo2maxSources = ['apple_health', 'estimate'] as const;
export const Vo2maxSource = z.enum(vo2maxSources).meta({ id: 'Vo2maxSource' });
export type Vo2maxSource = z.output<typeof Vo2maxSource>;

export const Vo2maxReadingData = z
  .strictObject({
    measuredAt: z.iso.datetime({ offset: true }),
    timeZone: z
      .string()
      .min(1)
      .max(64)
      .meta({ description: 'IANA time zone of the measurement', example: 'Europe/Berlin' }),
    value: vo2max.meta({ description: 'ml/kg/min' }),
    source: z.literal('apple_health'),
    externalId: z.string().min(1).max(200).meta({
      description: 'The source’s sample id (HealthKit UUID). One reading per source and id: a second one is rejected.',
    }),
  })
  .meta({ id: 'Vo2maxReadingData' });
export type Vo2maxReadingData = z.output<typeof Vo2maxReadingData>;

/** Longest range of `GET /v1/vo2max`, in days. */
export const VO2MAX_MAX_DAYS = 731;

export const Vo2maxQuery = z
  .strictObject({
    from: day.meta({ description: 'First day (inclusive)' }),
    to: day.meta({
      description: `Last day (inclusive), at most ${VO2MAX_MAX_DAYS - 1} days after \`from\` (${VO2MAX_MAX_DAYS} days in all)`,
    }),
  })
  .refine(
    ({ from, to }) => from <= to && Date.parse(to) - Date.parse(from) < VO2MAX_MAX_DAYS * 86_400_000,
    'Invalid range',
  );
export type Vo2maxQuery = z.output<typeof Vo2maxQuery>;

export const Vo2maxDay = z
  .object({
    date: day,
    value: z.number().meta({ description: 'ml/kg/min' }),
    source: Vo2maxSource.meta({
      description:
        'A day with a device value shows it (the last of the day); estimates fill only days without one (their mean)',
    }),
  })
  .meta({ id: 'Vo2maxDay' });

/** `GET /v1/vo2max`: the days of the range that have a value. */
export const Vo2maxTrend = z
  .object({ days: z.array(Vo2maxDay).meta({ description: 'Oldest first' }) })
  .meta({ id: 'Vo2maxTrend' });
export type Vo2maxTrend = z.output<typeof Vo2maxTrend>;
