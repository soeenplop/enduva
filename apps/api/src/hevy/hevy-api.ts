import * as z from 'zod';

// Hevy's public API (https://developers.hevy.com/docs, OpenAPI 0.0.1), with a user's personal API key in the `api-key`
// header. Only what the sync needs. Responses are validated loosely: unknown fields are ignored, so a field Hevy adds
// doesn't break the sync. The key is never logged: errors carry the HTTP status only.

/** How long one request may take. */
const TIMEOUT_MS = 15_000;

/**
 * `invalid_key`: 401/403, or 404 on the user's own info (Hevy refused the key). `rate_limited`: 429. `unavailable`:
 * Hevy didn't answer, answered 5xx or something unreadable. `not_found`: 404 on a workout or exercise template.
 */
export type HevyErrorKind = 'invalid_key' | 'rate_limited' | 'unavailable' | 'not_found';

export class HevyApiError extends Error {
  override readonly name = 'HevyApiError';

  constructor(
    readonly kind: HevyErrorKind,
    readonly status: number | undefined,
  ) {
    super(`Hevy API request failed (${kind}${status === undefined ? '' : `, ${status}`})`);
  }
}

const UserInfoResponse = z.looseObject({ data: z.looseObject({ id: z.string() }) });

const id = z.string().min(1).max(100);
const num = z.number().nullish();

export const HevySet = z.looseObject({
  index: z.number(),
  /** `normal`, `warmup`, `dropset` or `failure`. */
  type: z.string(),
  weight_kg: num,
  reps: num,
  distance_meters: num,
  duration_seconds: num,
  rpe: num,
});
export type HevySet = z.output<typeof HevySet>;

export const HevyExercise = z.looseObject({
  index: z.number(),
  title: z.string(),
  notes: z.string().nullish(),
  exercise_template_id: id,
  superset_id: num,
  sets: z.array(HevySet),
});
export type HevyExercise = z.output<typeof HevyExercise>;

export const HevyWorkout = z.looseObject({
  id,
  title: z.string().nullish(),
  description: z.string().nullish(),
  start_time: z.iso.datetime({ offset: true }),
  end_time: z.iso.datetime({ offset: true }),
  updated_at: z.iso.datetime({ offset: true }),
  exercises: z.array(HevyExercise),
});
export type HevyWorkout = z.output<typeof HevyWorkout>;

export const HevyExerciseTemplate = z.looseObject({
  id,
  title: z.string(),
  type: z.string().nullish(),
  primary_muscle_group: z.string().nullish(),
  secondary_muscle_groups: z.array(z.string()).nullish(),
  equipment: z.string().nullish(),
  is_custom: z.boolean().nullish(),
});
export type HevyExerciseTemplate = z.output<typeof HevyExerciseTemplate>;

// A routine's target sets and exercises (GET /v1/routines). Hevy's routine schema lists no notes or RPE, but its
// write schema has routine notes: both are read when present.
export const HevyRoutineSet = z.looseObject({
  index: z.number(),
  type: z.string(),
  weight_kg: num,
  reps: num,
  rep_range: z.looseObject({ start: num, end: num }).nullish(),
  distance_meters: num,
  duration_seconds: num,
  rpe: num,
  /** Steps or floors of a stair machine set: nothing in Enduva holds them. */
  custom_metric: num,
});
export type HevyRoutineSet = z.output<typeof HevyRoutineSet>;

export const HevyRoutineExercise = z.looseObject({
  index: z.number(),
  title: z.string(),
  rest_seconds: num,
  notes: z.string().nullish(),
  exercise_template_id: id,
  superset_id: num,
  sets: z.array(HevyRoutineSet),
});
export type HevyRoutineExercise = z.output<typeof HevyRoutineExercise>;

export const HevyRoutine = z.looseObject({
  id,
  title: z.string().nullish(),
  folder_id: num,
  notes: z.string().nullish(),
  updated_at: z.iso.datetime({ offset: true }),
  exercises: z.array(HevyRoutineExercise),
});
export type HevyRoutine = z.output<typeof HevyRoutine>;

export const HevyWorkoutEvent = z.union([
  z.looseObject({ type: z.literal('updated'), workout: HevyWorkout }),
  z.looseObject({ type: z.literal('deleted'), id }),
]);
export type HevyWorkoutEvent = z.output<typeof HevyWorkoutEvent>;

const page = { page: z.int(), page_count: z.int() };
const WorkoutPage = z.looseObject({ ...page, workouts: z.array(HevyWorkout) });
const EventPage = z.looseObject({ ...page, events: z.array(HevyWorkoutEvent) });
const RoutinePage = z.looseObject({ ...page, routines: z.array(HevyRoutine) });

/** Hevy's largest page of workouts, workout events and routines. */
export const HEVY_PAGE_SIZE = 10;

export class HevyApi {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
    private readonly fetchFn: typeof fetch = fetch,
    /** Aborts every request, e.g. when pg-boss gives up on the job's attempt. */
    private readonly signal?: AbortSignal,
  ) {}

  /** Checks the key: Hevy answers the user's own info only for a valid one. */
  async userId(): Promise<string> {
    return (await this.get('/v1/user/info', UserInfoResponse, 'invalid_key')).data.id;
  }

  /** One page (from 1) of the user's workouts, newest first. */
  workouts(pageNumber: number) {
    return this.get(`/v1/workouts?page=${pageNumber}&pageSize=${HEVY_PAGE_SIZE}`, WorkoutPage);
  }

  /** One page (from 1) of the workouts updated or deleted since `since`, newest first. */
  events(since: Date, pageNumber: number) {
    const query = new URLSearchParams({ page: String(pageNumber), pageSize: String(HEVY_PAGE_SIZE) });
    query.set('since', since.toISOString());
    return this.get(`/v1/workouts/events?${query.toString()}`, EventPage);
  }

  /** One page (from 1) of the user's routines. */
  routines(pageNumber: number) {
    return this.get(`/v1/routines?page=${pageNumber}&pageSize=${HEVY_PAGE_SIZE}`, RoutinePage);
  }

  exerciseTemplate(templateId: string) {
    return this.get(`/v1/exercise_templates/${encodeURIComponent(templateId)}`, HevyExerciseTemplate);
  }

  protected async get<T>(path: string, schema: z.ZodType<T>, notFound: HevyErrorKind = 'not_found'): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchFn(`${this.baseUrl}${path}`, {
        headers: { 'api-key': this.apiKey, accept: 'application/json' },
        redirect: 'error',
        signal:
          this.signal === undefined
            ? AbortSignal.timeout(TIMEOUT_MS)
            : AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), this.signal]),
      });
    } catch {
      throw new HevyApiError('unavailable', undefined);
    }
    const { status } = response;
    if (!response.ok) {
      // Best effort: a body stream that already failed must not hide the status.
      await response.body?.cancel().catch(() => undefined);
      if (status === 401 || status === 403) throw new HevyApiError('invalid_key', status);
      if (status === 404) throw new HevyApiError(notFound, status);
      if (status === 429) throw new HevyApiError('rate_limited', status);
      throw new HevyApiError('unavailable', status);
    }
    const parsed = schema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) throw new HevyApiError('unavailable', status);
    return parsed.data;
  }
}
