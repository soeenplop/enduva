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

export class HevyApi {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  /** Checks the key: Hevy answers the user's own info only for a valid one. */
  async userId(): Promise<string> {
    return (await this.get('/v1/user/info', UserInfoResponse, 'invalid_key')).data.id;
  }

  protected async get<T>(path: string, schema: z.ZodType<T>, notFound: HevyErrorKind = 'not_found'): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchFn(`${this.baseUrl}${path}`, {
        headers: { 'api-key': this.apiKey, accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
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
