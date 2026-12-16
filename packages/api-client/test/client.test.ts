import { describe, expect, it, vi } from 'vitest';

import {
  ApiResponseError,
  createActivityImport,
  deleteActivityShare,
  deleteMe,
  deletePrivacyZone,
  downloadDataExport,
  getHealth,
  getMe,
  type Me,
  putDailyActiveEnergy,
  requestDataExport,
  UNEXPECTED_RESPONSE,
  updateMe,
  uploadAiRecognitionPhoto,
} from '../src/index.js';

const me: Me = {
  id: '0b5f8f6e-6c1e-4b7a-9d6a-3d1f1f3b2c4a',
  displayName: 'Synthetic Sam',
  birthDate: null,
  sex: null,
  heightCm: 181,
  goals: [],
  locale: 'de',
  localeChosen: false,
  timeZone: 'Europe/Berlin',
  loadModel: 'trimp',
  role: 'user',
  onboardingCompletedAt: null,
  version: 2,
};

/** A fetch stand-in that records the request and answers with one response. A string body is sent as is. */
function stub(status: number, body?: unknown, headers: Record<string, string> = {}, statusText = '') {
  const calls: Request[] = [];
  const fetch = vi.fn(async (url: URL | RequestInfo, init?: RequestInit) => {
    calls.push(new Request(url, init));
    const text = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
    return new Response(text, { status, headers, statusText });
  });
  return { fetch, calls };
}

let stubbed: typeof fetch;

describe('generated client', () => {
  it('sends the bearer token and If-None-Match, and returns the typed body with its ETag', async () => {
    const { fetch, calls } = stub(200, me, { 'content-type': 'application/json; charset=utf-8', etag: '"2-x"' });
    const res = await getMe(
      { 'If-None-Match': '"1-x"' },
      { baseUrl: 'https://api.example.test/prefix', accessToken: 'token', fetch },
    );
    expect(calls[0]?.url).toBe('https://api.example.test/prefix/v1/me');
    expect(calls[0]?.method).toBe('GET');
    expect(calls[0]?.headers.get('authorization')).toBe('Bearer token');
    expect(calls[0]?.headers.get('if-none-match')).toBe('"1-x"');
    expect(res.status).toBe(200);
    if (res.status === 200) expect(res.data.timeZone).toBe('Europe/Berlin');
    expect(res.headers.get('etag')).toBe('"2-x"');
  });

  it('sends If-Match and the JSON body, and decodes a problem+json error by status', async () => {
    const problem = { type: 'about:blank', title: 'Precondition Failed', status: 412, code: 'precondition_failed' };
    const { fetch, calls } = stub(412, problem, { 'content-type': 'application/problem+json; charset=utf-8' });
    const res = await updateMe({ heightCm: null }, { 'If-Match': '"1-x"' }, { baseUrl: 'http://h', fetch });
    expect(calls[0]?.method).toBe('PATCH');
    expect(calls[0]?.headers.get('if-match')).toBe('"1-x"');
    expect(calls[0]?.headers.get('content-type')).toBe('application/json');
    expect(calls[0]?.headers.has('authorization')).toBe(false);
    expect(await calls[0]?.text()).toBe('{"heightCm":null}');
    // The status narrows the body type: a 412 carries a Problem.
    if (res.status !== 412) throw new Error(`unexpected ${res.status}`);
    expect(res.data.code).toBe('precondition_failed');
  });

  it('returns no body for a 304', async () => {
    const notModified = stub(304, undefined, { etag: '"2-x"' });
    const res = await getMe({ 'If-None-Match': '"2-x"' }, { baseUrl: 'http://h', fetch: notModified.fetch });
    expect(res).toMatchObject({ status: 304, data: undefined });
  });

  it('sends the deletion confirmation and returns no body for the 202', async () => {
    const { fetch, calls } = stub(202);
    const res = await deleteMe({ confirmation: 'DELETE' }, { baseUrl: 'http://h', accessToken: 'token', fetch });
    expect(calls[0]?.method).toBe('DELETE');
    expect(await calls[0]?.text()).toBe('{"confirmation":"DELETE"}');
    expect(res).toMatchObject({ status: 202, data: undefined });
  });

  it('returns an unexpected-response problem for a 204 from deleteMe or requestDataExport', async () => {
    const { fetch } = stub(204, undefined, { 'cache-control': 'no-store' });
    const options = { baseUrl: 'http://h', fetch };
    const deletion = await deleteMe({ confirmation: 'DELETE' }, options);
    const dataExport = await requestDataExport(options);

    for (const res of [deletion, dataExport]) {
      expect(res).toMatchObject({ status: 204, data: { status: 204, code: UNEXPECTED_RESPONSE } });
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
  });

  it('returns no body for empty 204 DELETE responses (deletePrivacyZone, deleteActivityShare)', async () => {
    const zoneId = '0b5f8f6e-6c1e-4b7a-9d6a-3d1f1f3b2c4a';
    const activityId = '1b5f8f6e-6c1e-4b7a-9d6a-3d1f1f3b2c4b';

    const zoneStub = stub(204, undefined, { 'cache-control': 'no-store' });
    const zoneRes = await deletePrivacyZone(zoneId, {
      baseUrl: 'http://h',
      accessToken: 'token',
      fetch: zoneStub.fetch,
    });
    expect(zoneStub.calls[0]?.method).toBe('DELETE');
    expect(zoneStub.calls[0]?.url).toBe(`http://h/v1/privacy-zones/${zoneId}`);
    expect(zoneRes).toMatchObject({ status: 204, data: undefined });
    expect(zoneRes.headers.get('cache-control')).toBe('no-store');

    const shareStub = stub(204, undefined, { 'cache-control': 'no-store' });
    const shareRes = await deleteActivityShare(activityId, {
      baseUrl: 'http://h',
      accessToken: 'token',
      fetch: shareStub.fetch,
    });
    expect(shareStub.calls[0]?.method).toBe('DELETE');
    expect(shareStub.calls[0]?.url).toBe(`http://h/v1/activities/${activityId}/share`);
    expect(shareRes).toMatchObject({ status: 204, data: undefined });
    expect(shareRes.headers.get('cache-control')).toBe('no-store');
  });

  it('returns no body for the declared 204 from putDailyActiveEnergy', async () => {
    const { fetch, calls } = stub(204, undefined, { 'cache-control': 'no-store' });
    const res = await putDailyActiveEnergy(
      { days: [{ date: '2026-12-01', kcal: 400 }] },
      { baseUrl: 'http://h/prefix', fetch },
    );
    expect(calls[0]?.method).toBe('PUT');
    expect(calls[0]?.url).toBe('http://h/prefix/v1/nutrition/active-energy');
    expect(res).toMatchObject({ status: 204, data: undefined });
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('returns no body for the 204 of a meal photo upload (uploadAiRecognitionPhoto)', async () => {
    const { fetch, calls } = stub(204, undefined, { 'cache-control': 'no-store' });
    const id = '0b5f8f6e-6c1e-4b7a-9d6a-3d1f1f3b2c4a';
    const res = await uploadAiRecognitionPhoto(
      id,
      new Blob([new Uint8Array([0xff, 0xd8])], { type: 'image/jpeg' }),
      { token: 't' },
      { baseUrl: 'http://h', fetch },
    );
    expect(calls[0]?.method).toBe('PUT');
    expect(calls[0]?.url).toBe(`http://h/v1/ai/nutrition/recognitions/${id}/photo?token=t`);
    expect(res).toMatchObject({ status: 204, data: undefined });
  });

  it('returns the JSON body of a 201 POST (createActivityImport)', async () => {
    const created = {
      import: {
        id: '0b5f8f6e-6c1e-4b7a-9d6a-3d1f1f3b2c4a',
        status: 'awaiting_upload',
        format: null,
        error: null,
        activityId: null,
        duplicate: false,
        createdAt: '2026-12-01T10:00:00.000Z',
        updatedAt: '2026-12-01T10:00:00.000Z',
      },
      upload: { url: 'https://storage.example/upload', maxBytes: 16_777_216 },
    };
    const { fetch, calls } = stub(201, created, { 'content-type': 'application/json; charset=utf-8' });
    const res = await createActivityImport({ timeZone: 'Europe/Berlin' }, { baseUrl: 'http://h', fetch });
    expect(calls[0]?.method).toBe('POST');
    expect(res).toMatchObject({ status: 201, data: created });
  });

  it('rejects a 201 POST without a JSON object body with ApiResponseError', async () => {
    const { fetch } = stub(201, '', { 'content-type': 'application/json' });
    const call = createActivityImport({ timeZone: 'Europe/Berlin' }, { baseUrl: 'http://h', fetch });
    await expect(call).rejects.toBeInstanceOf(ApiResponseError);
    await expect(call).rejects.toMatchObject({ status: 201 });
  });

  it('returns the JSON body of a 202 (requestDataExport)', async () => {
    const pending = { status: 'pending', requestedAt: '2026-11-29T10:00:00.000Z', expiresAt: null };
    const { fetch, calls } = stub(202, pending, { 'content-type': 'application/json; charset=utf-8' });
    const res = await requestDataExport({ baseUrl: 'http://h', accessToken: 'token', fetch });
    expect(calls[0]?.method).toBe('POST');
    expect(res).toMatchObject({ status: 202, data: pending });
  });

  it.each([
    ['no body', undefined, 'application/json'],
    ['an empty body', '', 'application/json'],
    ['HTML', '<html>Accepted</html>', 'text/html'],
    ['a JSON array', '[]', 'application/json'],
  ])('rejects a requestDataExport 202 with %s with ApiResponseError', async (_case, body, contentType) => {
    const { fetch } = stub(202, body, { 'content-type': contentType });
    const call = requestDataExport({ baseUrl: 'http://h', fetch });
    await expect(call).rejects.toBeInstanceOf(ApiResponseError);
    await expect(call).rejects.toMatchObject({ status: 202 });
  });

  it('returns a ZIP download as a Blob with its bytes (downloadDataExport)', async () => {
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff]);
    const fetch = vi.fn(async () => new Response(zip, { status: 200, headers: { 'content-type': 'application/zip' } }));
    const res = await downloadDataExport({ baseUrl: 'http://h', accessToken: 'token', fetch });
    if (res.status !== 200) throw new Error(`unexpected ${res.status}`);
    expect(res.data).toBeInstanceOf(Blob);
    expect(new Uint8Array(await res.data.arrayBuffer())).toEqual(zip);
  });

  it.each([
    ['an HTML page from a proxy', 502, '<html>Bad Gateway</html>', 'text/html', 'Bad Gateway'],
    ['malformed problem JSON', 500, '{"type":"about:bl', 'application/problem+json', ''],
    ['a JSON body that is no problem', 400, '{"error":"nope"}', 'application/json', 'Bad Request'],
    ['no body', 503, undefined, 'text/plain', ''],
  ])('makes up a Problem for an error with %s, instead of throwing or returning undefined', async (...args) => {
    const [, status, body, contentType, statusText] = args;
    const { fetch } = stub(status, body, { 'content-type': contentType }, statusText);
    const res = await getHealth({}, { baseUrl: 'http://h', fetch });
    if (res.status === 200 || res.status === 304) throw new Error(`unexpected ${res.status}`);
    // The generated type promises a Problem for every error status, and it is one.
    expect(res.data.code).toBe(UNEXPECTED_RESPONSE);
    expect(res.data).toEqual({
      type: 'about:blank',
      title: statusText === '' ? 'Unexpected response' : statusText,
      status,
      code: UNEXPECTED_RESPONSE,
    });
  });

  it.each([
    ['a bodyless 204 to a GET', 204, undefined, () => getHealth({}, { baseUrl: 'http://h', fetch: stubbed })],
    [
      'a 304 to a PATCH',
      304,
      undefined,
      () => updateMe({}, { 'If-Match': '"1-x"' }, { baseUrl: 'http://h', fetch: stubbed }),
    ],
    [
      'an undocumented 201 with JSON',
      201,
      JSON.stringify(me),
      () => getMe({}, { baseUrl: 'http://h', fetch: stubbed }),
    ],
  ])('gives %s the Problem its generated type promises', async (_case, status, body, call) => {
    stubbed = stub(status, body, { 'content-type': 'application/json' }).fetch;
    const res = await call();
    expect(res.status).toBe(status);
    expect((res.data as { code: string }).code).toBe(UNEXPECTED_RESPONSE);
  });

  it('passes a real problem body through unchanged', async () => {
    const problem = { type: 'about:blank', title: 'Too Many Requests', status: 429, code: 'rate_limited', detail: 'x' };
    const { fetch } = stub(429, problem, { 'content-type': 'application/problem+json' });
    expect((await getHealth({}, { baseUrl: 'http://h', fetch })).data).toEqual(problem);
  });

  it.each([
    ['HTML', '<html>Hi</html>', 'text/html'],
    ['malformed JSON', '{"status":', 'application/json'],
    ['an empty body', '', 'application/json'],
    ['JSON null', 'null', 'application/json'],
    ['a JSON array', '[]', 'application/json'],
    ['a JSON primitive', '42', 'application/json'],
  ])('rejects a success response with %s with ApiResponseError', async (_case, body, contentType) => {
    const { fetch } = stub(200, body, { 'content-type': contentType });
    const call = getHealth({}, { baseUrl: 'http://h', fetch });
    await expect(call).rejects.toBeInstanceOf(ApiResponseError);
    await expect(call).rejects.toMatchObject({ status: 200 });
  });

  it('refuses a call without baseUrl before any request', async () => {
    const { fetch } = stub(200, { status: 'ok' });
    await expect(getHealth({}, { fetch })).rejects.toThrow('`baseUrl` is required');
    expect(fetch).not.toHaveBeenCalled();
  });
});
