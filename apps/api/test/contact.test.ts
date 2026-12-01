import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CONTACT_LIMIT } from '../src/contact/contact.controller.js';
import { createTestApp, http, logCapture, testEnv } from './support.js';

const configured = { TURNSTILE_SECRET: 'turnstile-test-secret', RESEND_API_KEY: 're_test_key' };
const message = {
  name: 'Erika Mustermann',
  email: 'erika@example.org',
  message: 'Hallo, eine Frage zu Enduva.',
  turnstileToken: 'turnstile-token',
};

const requestUrl = (input: string | URL | Request) =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

/** Stands in for Cloudflare's siteverify and Resend, the only two hosts the route calls. */
function stubProviders({
  captcha = true,
  action = 'contact',
  hostname = 'enduva.de',
  mailStatus = 200,
}: {
  captcha?: boolean;
  action?: string | null;
  hostname?: string | null;
  mailStatus?: number;
} = {}) {
  const fetchMock = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
    const url = requestUrl(input);
    if (url.startsWith('https://challenges.cloudflare.com/'))
      return Response.json({
        success: captcha,
        ...(action === null ? {} : { action }),
        ...(hostname === null ? {} : { hostname }),
        'error-codes': captcha ? [] : ['invalid-input-response'],
      });
    if (url === 'https://api.resend.com/emails') return Response.json({ id: 'mail' }, { status: mailStatus });
    throw new Error(`unexpected fetch ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** The bodies (a string each: form or JSON) and headers of the calls to one host. */
const calls = (fetchMock: ReturnType<typeof stubProviders>, host: string) =>
  fetchMock.mock.calls
    .filter(([input]) => requestUrl(input).includes(host))
    .map(([, init]) => ({ body: init?.body as string, headers: new Headers(init?.headers) }));

describe('POST /v1/contact', () => {
  let app: NestExpressApplication;
  const logs = logCapture();

  beforeEach(async () => {
    app = await createTestApp(testEnv({ ...configured, LOG_LEVEL: 'info' }), { logDestination: logs });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await app.close();
  });

  it('verifies the Turnstile token and mails the message with Reply-To set to the sender', async () => {
    const fetchMock = stubProviders();
    const res = await http(app).post('/v1/contact').send(message).expect(204);
    expect(res.headers['cache-control']).toBe('no-store');

    const [verify] = calls(fetchMock, 'challenges.cloudflare.com');
    const form = new URLSearchParams(verify?.body);
    expect(form.get('secret')).toBe(configured.TURNSTILE_SECRET);
    expect(form.get('response')).toBe(message.turnstileToken);

    const [mail] = calls(fetchMock, 'api.resend.com');
    expect(mail?.headers.get('authorization')).toBe(`Bearer ${configured.RESEND_API_KEY}`);
    expect(JSON.parse(mail?.body ?? '')).toEqual({
      from: 'Enduva <noreply@enduva.de>',
      to: ['hello@binda.one'],
      reply_to: message.email,
      subject: 'Kontaktformular enduva.de: Erika Mustermann',
      text: `Name: Erika Mustermann\nE-Mail: erika@example.org\n\n${message.message}\n`,
    });
  });

  it('keeps the subject on one line and works without a name', async () => {
    const fetchMock = stubProviders();
    await http(app)
      .post('/v1/contact')
      .send({ ...message, name: 'Eve\r\nBcc: x@example.org' })
      .expect(204);
    await http(app)
      .post('/v1/contact')
      .send({ ...message, name: undefined })
      .expect(204);
    const [first, second] = calls(fetchMock, 'api.resend.com').map((call) => JSON.parse(call.body));
    expect(first.subject).toBe('Kontaktformular enduva.de: Eve Bcc: x@example.org');
    expect(second.subject).toBe('Kontaktformular enduva.de: erika@example.org');
  });

  it.each([
    ['no email', { ...message, email: undefined }],
    ['an invalid email', { ...message, email: 'not-an-email' }],
    ['an empty message', { ...message, message: '   ' }],
    ['a message over 5000 characters', { ...message, message: 'x'.repeat(5001) }],
    ['a name over 100 characters', { ...message, name: 'x'.repeat(101) }],
    ['no Turnstile token', { ...message, turnstileToken: undefined }],
    ['an unknown field', { ...message, phone: '0123' }],
  ])('answers 400 bad_request to %s, without echoing input or calling out', async (_label, body) => {
    const fetchMock = stubProviders();
    const res = await http(app).post('/v1/contact').send(body).expect(400);
    expect(res.body).toMatchObject({ code: 'bad_request' });
    expect(JSON.stringify(res.body)).not.toContain('erika');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers 400 captcha_failed when Turnstile refuses the token, and sends nothing', async () => {
    const fetchMock = stubProviders({ captcha: false });
    const res = await http(app).post('/v1/contact').send(message).expect(400);
    expect(res.body).toMatchObject({ code: 'captcha_failed' });
    expect(calls(fetchMock, 'api.resend.com')).toEqual([]);
  });

  it.each([
    ['a different action', { action: 'login', hostname: 'enduva.de' }],
    ['a missing action', { action: null, hostname: 'enduva.de' }],
    ['another hostname (e.g. sign-in app)', { action: 'contact', hostname: 'app.enduva.de' }],
    ['a missing hostname', { action: 'contact', hostname: null }],
  ])('answers 400 captcha_failed when Turnstile succeeds for %s', async (_label, response) => {
    const fetchMock = stubProviders({ captcha: true, ...response });
    const res = await http(app).post('/v1/contact').send(message).expect(400);
    expect(res.body).toMatchObject({ code: 'captcha_failed' });
    expect(calls(fetchMock, 'api.resend.com')).toEqual([]);
  });

  it('rejects non-JSON submissions with 415 unsupported_media_type', async () => {
    const fetchMock = stubProviders();
    const res = await http(app)
      .post('/v1/contact')
      .type('form')
      .send({ email: message.email, message: message.message, turnstileToken: message.turnstileToken })
      .expect(415);
    expect(res.body).toMatchObject({ code: 'unsupported_media_type' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers 503 contact_unavailable when the mail provider fails', async () => {
    stubProviders({ mailStatus: 500 });
    const res = await http(app).post('/v1/contact').send(message).expect(503);
    expect(res.body).toMatchObject({ code: 'contact_unavailable' });
  });

  it('answers a filled-in honeypot like a delivery but sends nothing', async () => {
    const fetchMock = stubProviders();
    await http(app)
      .post('/v1/contact')
      .send({ ...message, website: 'https://spam.example' })
      .expect(204);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never logs the message, the sender or the name', async () => {
    stubProviders({ mailStatus: 500 });
    await http(app).post('/v1/contact').send(message).expect(503);
    stubProviders();
    await http(app).post('/v1/contact').send(message).expect(204);
    const text = logs.text();
    expect(text).toContain('/v1/contact');
    for (const value of [message.message, message.email, message.name, message.turnstileToken])
      expect(text).not.toContain(value);
  });

  it(`allows ${CONTACT_LIMIT} requests per client IP and window, then 429`, async () => {
    stubProviders();
    for (let i = 0; i < CONTACT_LIMIT; i++) await http(app).post('/v1/contact').send(message).expect(204);
    const res = await http(app).post('/v1/contact').send(message).expect(429);
    expect(res.body).toMatchObject({ code: 'rate_limited' });
  });

  it('allows the landing origin through CORS and no other', async () => {
    const preflight = await http(app)
      .options('/v1/contact')
      .set('Origin', 'https://enduva.de')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type')
      .expect(204);
    expect(preflight.headers['access-control-allow-origin']).toBe('https://enduva.de');
    expect(preflight.headers['access-control-allow-headers']).toBe('Content-Type');
    expect(preflight.headers['access-control-allow-credentials']).toBeUndefined();

    const foreign = await http(app).options('/v1/contact').set('Origin', 'https://evil.example').expect(204);
    expect(foreign.headers['access-control-allow-origin']).toBeUndefined();

    stubProviders();
    const post = await http(app).post('/v1/contact').set('Origin', 'https://enduva.de').send(message).expect(204);
    expect(post.headers['access-control-allow-origin']).toBe('https://enduva.de');
  });
});

describe('POST /v1/contact without TURNSTILE_SECRET and RESEND_API_KEY', () => {
  it('answers 503 contact_unavailable', async () => {
    const app = await createTestApp(testEnv());
    try {
      const fetchMock = stubProviders();
      const res = await http(app).post('/v1/contact').send(message).expect(503);
      expect(res.body).toMatchObject({ code: 'contact_unavailable' });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      await app.close();
    }
  });
});

describe('POST /v1/contact rate-limit buckets with TRUST_PROXY', () => {
  it('gives distinct forwarded client IPs separate buckets when behind a trusted proxy', async () => {
    const app = await createTestApp(testEnv({ ...configured, TRUST_PROXY: '127.0.0.1, ::1' }));
    try {
      stubProviders();
      for (let i = 0; i < CONTACT_LIMIT; i++)
        await http(app).post('/v1/contact').set('X-Forwarded-For', '203.0.113.10').send(message).expect(204);
      await http(app).post('/v1/contact').set('X-Forwarded-For', '203.0.113.10').send(message).expect(429);
      // Another visitor behind the same proxy still gets their own bucket.
      await http(app).post('/v1/contact').set('X-Forwarded-For', '203.0.113.11').send(message).expect(204);
    } finally {
      vi.unstubAllGlobals();
      await app.close();
    }
  });

  it('ignores X-Forwarded-For from an untrusted peer', async () => {
    const app = await createTestApp(testEnv({ ...configured, TRUST_PROXY: '198.51.100.1' }));
    try {
      stubProviders();
      for (let i = 0; i < CONTACT_LIMIT; i++)
        await http(app)
          .post('/v1/contact')
          .set('X-Forwarded-For', `203.0.113.${20 + i}`)
          .send(message)
          .expect(204);
      await http(app).post('/v1/contact').set('X-Forwarded-For', '203.0.113.99').send(message).expect(429);
    } finally {
      vi.unstubAllGlobals();
      await app.close();
    }
  });
});
