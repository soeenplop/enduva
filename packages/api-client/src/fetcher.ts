/**
 * Per-call settings, passed as the generated functions' last argument. Nothing is module-global, so one SSR process
 * can serve many users at once. `baseUrl` is optional only because Orval makes that argument optional: a call without
 * it throws before any request is made.
 */
export interface ApiRequestInit extends RequestInit {
  /** Origin (and optional path prefix) of the API, e.g. `https://api.example.com`. */
  readonly baseUrl?: string;
  /** The user's Supabase access token, sent as `Authorization: Bearer …`. */
  readonly accessToken?: string;
  /** Defaults to the global `fetch`. */
  readonly fetch?: typeof fetch;
}

const JSON_TYPES = /^application\/(?:problem\+)?json(?:;|$)/i;
/** Binary success bodies the spec declares (`GET /v1/me/export/download`): returned as a `Blob`. */
const BINARY_TYPES = /^application\/zip(?:;|$)/i;

/**
 * The `code` of the problem this client makes up when an error response carries no problem body (a proxy's HTML 502,
 * a truncated body). The API never sends it.
 */
export const UNEXPECTED_RESPONSE = 'unexpected_response';

/** A success response without the JSON body its generated type promises. Holds no part of the body. */
export class ApiResponseError extends Error {
  override readonly name = 'ApiResponseError';

  constructor(readonly status: number) {
    super(`apiFetch: ${status} response without a JSON body`);
  }
}

interface ProblemBody {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly code: string;
  readonly detail?: string;
}

const isProblem = (body: unknown): body is ProblemBody => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return false;
  const { type, title, status, code, detail } = body as Record<string, unknown>;
  return (
    typeof type === 'string' &&
    typeof title === 'string' &&
    typeof code === 'string' &&
    Number.isInteger(status) &&
    (detail === undefined || typeof detail === 'string')
  );
};

function parseJson(text: string, contentType: string | null): { ok: true; value: unknown } | { ok: false } {
  if (text === '' || !JSON_TYPES.test(contentType ?? '')) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/**
 * Orval mutator: every generated call goes through here. Returns `{ data, status, headers }`, which the generated
 * per-status response types discriminate on `status`, and `data` always has the type they promise for the current
 * operations (which declare `200`, `304` on GETs, `201` on `POST` creates (JSON), `202` on `DELETE /v1/me` (no body)
 * and `POST` async actions (JSON), `204` on `DELETE` and `POST` no-content actions (no body), and problem responses
 * for everything else, so Orval puts any other status, a GET `204`, a PATCH `304` and a GET `201` included, in the
 * `Problem` arm):
 *
 * - A `304` to a `GET` or `HEAD` has no body (`undefined`).
 * - A `204` to a `DELETE` or `POST` has no body (`undefined`).
 * - A `202` to a `DELETE` (`deleteMe`) has no body (`undefined`). Any other `202` (`requestDataExport`,
 *   `submitActivityImport`) carries its JSON object; without one (empty, malformed, not an object) the call rejects
 *   with `ApiResponseError`.
 * - A `201` to a `POST` (`createActivityImport`, `createPrivacyZone`) carries its parsed JSON object; without one the
 *   call rejects with `ApiResponseError`.
 * - A `200` with an `application/zip` body (`downloadDataExport`) carries it as a `Blob`.
 * - Any other `200` carries its parsed JSON object (not validated against the schema). Without a JSON object body
 *   (empty, malformed, `null`, an array or a primitive), the call rejects with `ApiResponseError`.
 * - Every other status carries a `Problem`: the response's problem body, or, if it has none (an HTML page from a
 *   proxy, malformed JSON, a bodyless `204` to a `GET`, an undocumented `201` to a `GET`), a made-up one with
 *   `code: UNEXPECTED_RESPONSE` and the response's status.
 *
 * So a call throws only on network failures, without `baseUrl`, and with `ApiResponseError`. An operation that later
 * declares another success status must extend these rules.
 */
export async function apiFetch<T>(path: string, init: ApiRequestInit = {}): Promise<T> {
  const { baseUrl, accessToken, fetch: fetchFn = fetch, ...request } = init;
  if (baseUrl === undefined) throw new TypeError('apiFetch: `baseUrl` is required');
  const headers = new Headers(request.headers);
  if (accessToken !== undefined) headers.set('Authorization', `Bearer ${accessToken}`);
  const url = new URL(path.replace(/^\//, ''), baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
  const res = await fetchFn(url, { ...request, headers });
  const { status } = res;
  const result = (data: unknown) => ({ data, status, headers: res.headers }) as T;
  const method = (request.method ?? 'GET').toUpperCase();
  if (status === 304 && (method === 'GET' || method === 'HEAD')) return result(undefined);
  if (status === 204 && (method === 'DELETE' || method === 'POST')) return result(undefined);
  if (status === 200 && BINARY_TYPES.test(res.headers.get('content-type') ?? '')) return result(await res.blob());
  // Only `DELETE /v1/me` declares a bodyless 202; any other 202 (`requestDataExport`, `submitActivityImport`) must carry its JSON object.
  if (status === 202 && method === 'DELETE') return result(undefined);
  const body = parseJson(await res.text(), res.headers.get('content-type'));
  if (status === 200 || status === 202 || (status === 201 && method === 'POST')) {
    if (!body.ok || typeof body.value !== 'object' || body.value === null || Array.isArray(body.value)) {
      throw new ApiResponseError(status);
    }
    return result(body.value);
  }
  if (body.ok && isProblem(body.value)) return result(body.value);
  const title = res.statusText === '' ? 'Unexpected response' : res.statusText;
  return result({ type: 'about:blank', title, status, code: UNEXPECTED_RESPONSE } satisfies ProblemBody);
}
