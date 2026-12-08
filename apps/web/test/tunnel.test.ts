// The browser SDK's tunnel: it forwards only envelopes for the configured DSN, with a capped body, and nothing of
// the request but the body. `fetch` (GlitchTip) is mocked.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { browserOptions, TUNNEL_PATH } from '../src/error-tracking/client';
import { MAX_ENVELOPE_BYTES, tunnelEnvelope } from '../src/error-tracking/tunnel.server';

const DSN = 'https://public@errors.example/7';
const ITEM = '{"type":"event"}\n{"exception":{}}';
const envelope = (dsn: string) => `${JSON.stringify({ event_id: 'abc', dsn })}\n${ITEM}`;
const post = (body: BodyInit, headers: Record<string, string> = {}) =>
  new Request('https://app.example/relay', { method: 'POST', body, headers });

const upstream = vi.fn<typeof fetch>();
vi.stubGlobal('fetch', upstream);
afterEach(() => upstream.mockReset());

describe('tunnelEnvelope', () => {
  it('forwards an envelope for the configured DSN, body unchanged, without cookies or client IP', async () => {
    upstream.mockResolvedValue(
      new Response('{}', { status: 200, headers: { 'retry-after': '60', 'set-cookie': 'x=1' } }),
    );
    const body = envelope(DSN);
    const res = await tunnelEnvelope(post(body, { cookie: 'session=secret', 'x-forwarded-for': '203.0.113.9' }), DSN);
    expect(res.status).toBe(200);
    expect(res.headers.get('retry-after')).toBe('60');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(upstream).toHaveBeenCalledOnce();
    const [url, init] = upstream.mock.calls[0] ?? [];
    expect(url).toBe('https://errors.example/api/7/envelope/?sentry_key=public');
    expect(new TextDecoder().decode(init?.body as Uint8Array)).toBe(body);
    expect(init?.headers).toEqual({ 'content-type': 'application/x-sentry-envelope' });
  });

  it("returns GlitchTip's status", async () => {
    upstream.mockResolvedValue(new Response(null, { status: 429 }));
    expect((await tunnelEnvelope(post(envelope(DSN)), DSN)).status).toBe(429);
  });

  it('answers 502 when GlitchTip is unreachable and 504 on a timeout', async () => {
    upstream.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect((await tunnelEnvelope(post(envelope(DSN)), DSN)).status).toBe(502);
    upstream.mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'));
    expect((await tunnelEnvelope(post(envelope(DSN)), DSN)).status).toBe(504);
  });

  it.each([
    ['another host', 'https://public@evil.example/7'],
    ['another project', 'https://public@errors.example/8'],
    ['another protocol', 'http://public@errors.example/7'],
  ])('rejects an envelope for %s', async (_, dsn) => {
    expect((await tunnelEnvelope(post(envelope(dsn)), DSN)).status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('rejects an envelope without a DSN or with a broken header', async () => {
    expect((await tunnelEnvelope(post(`{"event_id":"abc"}\n${ITEM}`), DSN)).status).toBe(400);
    expect((await tunnelEnvelope(post(`not json\n${ITEM}`), DSN)).status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('accepts only POST', async () => {
    const res = await tunnelEnvelope(new Request('https://app.example/relay'), DSN);
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST');
  });

  it('answers 413 above the size cap, declared or streamed', async () => {
    // Declared: an oversized Content-Length is rejected before the (small) body is read.
    const declared = post(envelope(DSN), { 'content-length': String(MAX_ENVELOPE_BYTES + 1) });
    expect((await tunnelEnvelope(declared, DSN)).status).toBe(413);
    expect(declared.bodyUsed).toBe(false);
    // Streamed: without Content-Length, the body is counted while it is read.
    const big = `${envelope(DSN)}${' '.repeat(MAX_ENVELOPE_BYTES)}`;
    const stream = new Blob([big]).stream();
    // `duplex` is required for a stream body but missing from the DOM types.
    const init = { method: 'POST', body: stream, duplex: 'half' } as RequestInit;
    const undeclared = new Request('https://app.example/relay', init);
    expect(undeclared.headers.get('content-length')).toBeNull();
    expect((await tunnelEnvelope(undeclared, DSN)).status).toBe(413);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('answers 404 without a configured DSN', async () => {
    expect((await tunnelEnvelope(post(envelope(DSN)), undefined)).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });
});

describe('browserOptions', () => {
  it('sends envelopes through the same-origin tunnel', () => {
    expect(TUNNEL_PATH).toBe('/relay');
    expect(browserOptions(DSN)).toMatchObject({ dsn: DSN, tunnel: '/relay' });
  });
});
