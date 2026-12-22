import * as z from 'zod';

// Thresholds and the daily training load (task 1.12b, ADR-0006).

const day = z.iso.date();

/** The scales a user can choose for their training load (#699, ADR-0006 → Load models). */
export const loadModels = ['trimp', 'tss'] as const;
/** In requests: one of the known models. */
export const LoadModel = z.enum(loadModels).meta({ id: 'LoadModel' });
export type LoadModel = z.output<typeof LoadModel>;

/** In responses an open string (ADR-0008), so a later model doesn't break shipped clients. */
export const loadModelResponse = z.string().meta({
  description:
    'The scale of the loads, CTL, ATL and TSB: `trimp` (Banister TRIMP^exp, the default) or `tss` (TSS-equivalent: one hour at threshold is 100). Show it as the unit',
});

export const HR_ZONE_BOUNDARY_COUNT = 4;

/** Four strictly ascending heart-rate boundaries in bpm splitting Z1–Z5 (`[Z1/Z2, Z2/Z3, Z3/Z4, Z4/Z5]`). */
export const hrZoneBoundaries = z
  .array(z.number().min(30).max(250))
  .min(HR_ZONE_BOUNDARY_COUNT)
  .max(HR_ZONE_BOUNDARY_COUNT)
  .refine(
    (b) => b[0]! < b[1]! && b[1]! < b[2]! && b[2]! < b[3]!,
    'Heart-rate zone boundaries must be strictly ascending',
  );

/** The thresholds, each null when unknown or not set. The ranges are the database's checks. */
const thresholdValues = {
  hrMax: z.number().min(60).max(250).nullable().meta({ description: 'Maximum heart rate, bpm' }),
  hrRest: z.number().min(20).max(150).nullable().meta({ description: 'Resting heart rate, bpm' }),
  lthr: z.number().min(60).max(250).nullable().meta({ description: 'Lactate threshold heart rate, bpm' }),
  thresholdSpeedMps: z
    .number()
    .min(0.5)
    .max(10)
    .nullable()
    .meta({ description: 'Running threshold pace as a speed, m/s' }),
  cssMps: z.number().min(0.2).max(3).nullable().meta({ description: 'Critical swim speed, m/s' }),
  hrZoneBoundaries: hrZoneBoundaries.nullable().meta({
    description:
      'Four ascending heart-rate boundaries in bpm splitting zones 1–5 ([Z1/Z2, Z2/Z3, Z3/Z4, Z4/Z5]); null when derived from HRmax and resting HR',
  }),
};

export const thresholdKeys = ['hrMax', 'hrRest', 'lthr', 'thresholdSpeedMps', 'cssMps'] as const;
export const ThresholdKey = z.enum(thresholdKeys).meta({ id: 'ThresholdKey' });
export type ThresholdKey = z.output<typeof ThresholdKey>;

/**
 * `PUT /v1/me/thresholds/{validFrom}`: the user's values from that day on. A missing or null value is left to older
 * overrides and the estimates.
 */
export const ThresholdOverrideUpdate = z
  .strictObject({
    ...thresholdValues,
    restingDays: z
      .array(z.object({ date: day, bpm: z.number().min(20).max(150) }).meta({ id: 'RestingHeartRateDay' }))
      .min(1)
      .max(366),
    appleHealth: z.boolean().meta({
      description: 'Sync Apple Health zone boundaries or daily resting heart rate, preserving manual overrides',
    }),
  })
  .partial()
  .refine(
    ({ appleHealth, hrZoneBoundaries, restingDays, ...scalars }) =>
      appleHealth
        ? Boolean(restingDays) !== Boolean(hrZoneBoundaries) && Object.values(scalars).every((value) => value == null)
        : !restingDays && (hrZoneBoundaries != null || Object.values(scalars).some((value) => value != null)),
    'Set at least one value or sync Apple Health readings',
  )
  .meta({ id: 'ThresholdOverrideUpdate' });
export type ThresholdOverrideUpdate = z.output<typeof ThresholdOverrideUpdate>;

/** A user override: values the user set, valid from `validFrom` until a later override sets them again. */
export const ThresholdOverride = z.object({ validFrom: day, ...thresholdValues }).meta({ id: 'ThresholdOverride' });
export type ThresholdOverride = z.output<typeof ThresholdOverride>;

export const ThresholdsQuery = z.strictObject({
  date: day.optional().meta({ description: 'The day the values apply to; default: today in the user’s time zone' }),
});

/** `GET /v1/me/thresholds`: the values on a day, which of them are estimates, and all of the user's overrides. */
export const Thresholds = z
  .object({
    date: day,
    values: z.object(thresholdValues),
    /** Values not set by the user: estimated from their sessions or age. Show them as estimates. */
    estimated: z.array(ThresholdKey),
    overrides: z.array(ThresholdOverride).meta({ description: 'Oldest first' }),
  })
  .meta({ id: 'Thresholds' });
export type Thresholds = z.output<typeof Thresholds>;

/** Longest range of `GET /v1/training-load`, in days. */
export const TRAINING_LOAD_MAX_DAYS = 731;

export const TrainingLoadQuery = z
  .strictObject({
    from: day.meta({ description: 'First day (inclusive)' }),
    to: day.meta({
      description: `Last day (inclusive), at most ${TRAINING_LOAD_MAX_DAYS - 1} days after \`from\` (${TRAINING_LOAD_MAX_DAYS} days in all)`,
    }),
  })
  .refine(
    ({ from, to }) => from <= to && Date.parse(to) - Date.parse(from) < TRAINING_LOAD_MAX_DAYS * 86_400_000,
    'Invalid range',
  );
export type TrainingLoadQuery = z.output<typeof TrainingLoadQuery>;

export const TrainingLoadDay = z
  .object({
    date: day,
    /** Sum of the day's session loads, on the user's load model. */
    load: z.number(),
    /** Fitness: 42-day exponentially weighted load. */
    ctl: z.number(),
    /** Fatigue: 7-day exponentially weighted load. */
    atl: z.number(),
    /** Form going into the day: yesterday's CTL minus yesterday's ATL. */
    tsb: z.number(),
  })
  .meta({ id: 'TrainingLoadDay' });

/** `GET /v1/training-load`: the stored days of the range; days before the first session are missing. */
export const TrainingLoad = z
  .object({
    days: z.array(TrainingLoadDay).meta({ description: 'Oldest first' }),
    plannedLoads: z
      .array(z.object({ date: z.iso.date(), load: z.number(), incomplete: z.boolean() }).meta({ id: 'PlannedDayLoad' }))
      .optional()
      .meta({
        description:
          'Estimates for the next 14 days after the range. Incomplete days omit sessions without a usable target or matching history.',
      }),
    /** A recompute is queued (a recent change): the days may still change shortly. */
    pending: z.boolean(),
    model: loadModelResponse,
    formBands: z
      .object({
        fresh: z.number().meta({ description: 'TSB above this reads as fresh' }),
        fatigued: z.number().meta({ description: 'TSB below this reads as fatigued; balanced in between' }),
      })
      .meta({
        id: 'FormBands',
        description: 'How to read TSB on this model: TSS +5 / −10, TRIMP^exp scaled by 1.75 (+8.75 / −17.5)',
      }),
  })
  .meta({ id: 'TrainingLoad' });
export type TrainingLoad = z.output<typeof TrainingLoad>;
