import type { ErrorEvent } from '@sentry/core';
import { describe, expect, test } from 'vitest';

import { privacyOptions, scrubBreadcrumb, scrubEvent, scrubString, scrubUrl } from '../src/index.js';

const jwt = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJhYmMifQ.c2lnbmF0dXJl';
const userId = '6f1c2b8e-5a4d-4c3b-9e2f-1a2b3c4d5e6f';
const signedUrl = 'https://abc.supabase.co/storage/v1/object/sign/activity-files/run.fit?token=signed-secret';
const health = { heartRateBpm: 172, weightKg: 81.4, diagnosis: 'asthma' };

/** An API error as the Node SDK builds it, with everything a careless integration could attach. */
const apiEvent: ErrorEvent = {
  type: undefined,
  event_id: 'e1',
  level: 'error',
  platform: 'node',
  environment: 'production',
  release: 'api@1.0.0',
  server_name: 'api-1',
  message: `upload failed for runner@example.com via ${signedUrl}`,
  logentry: { message: 'weight %s kg', params: [81.4] },
  transaction: 'POST /v1/activities?userId=42',
  user: { id: userId, email: 'runner@example.com', ip_address: '203.0.113.7', username: 'runner' },
  request: {
    method: 'POST',
    url: 'https://api.enduva.de/v1/activities?access_token=secret#frag',
    data: JSON.stringify(health),
    query_string: 'access_token=secret',
    cookies: { 'sb-access-token': jwt },
    headers: { authorization: `Bearer ${jwt}`, cookie: `sb=${jwt}` },
    env: { REMOTE_ADDR: '203.0.113.7' },
  },
  exception: {
    values: [
      {
        type: 'Error',
        value: `token ${jwt} rejected for postgres://enduva_api_login:hunter2@db.example.com/postgres`,
        mechanism: { type: 'generic', handled: false, data: { function: 'handler' } },
        stacktrace: { frames: [{ filename: 'app.js', lineno: 3, function: 'save', vars: { body: health } }] },
      },
    ],
  },
  contexts: {
    runtime: { name: 'node', version: 'v24' },
    response: { status_code: 500, data: health },
    trace: { trace_id: 't', span_id: 's', data: { 'url.query': 'token=secret' } },
    health,
  },
  tags: { route: '/v1/activities', link: signedUrl },
  extra: { body: health, password: 'hunter2' },
  breadcrumbs: [
    { category: 'console', message: JSON.stringify(health) },
    {
      category: 'http',
      type: 'http',
      data: {
        method: 'GET',
        url: signedUrl,
        status_code: 200,
        'url.query': 'token=signed-secret',
        request_body: health,
      },
    },
  ],
};

describe('scrubEvent', () => {
  const scrubbed = scrubEvent(apiEvent);
  const serialized = JSON.stringify(scrubbed);

  test('leaves no health data, secret or personal data in the serialized event', () => {
    for (const leak of [
      'heartRate',
      '172',
      '81.4',
      'asthma',
      'runner@example.com',
      'runner"',
      '203.0.113.7',
      jwt,
      'hunter2',
      'secret',
      'frag',
      'sb-access-token',
      'userId=42',
    ]) {
      expect(serialized).not.toContain(leak);
    }
  });

  test('keeps only a pseudonymous user ID and tells the server not to infer the IP', () => {
    expect(scrubbed.user).toEqual({ id: userId, ip_address: null });
    expect(scrubEvent({ type: undefined, user: { id: 'runner@example.com' } }).user).toEqual({ ip_address: null });
    expect(scrubEvent({ type: undefined }).user).toEqual({ ip_address: null });
  });

  test('keeps what is needed to debug: type, stack, method, path, runtime', () => {
    expect(scrubbed).toMatchObject({
      event_id: 'e1',
      level: 'error',
      release: 'api@1.0.0',
      transaction: 'POST /v1/activities',
      request: { method: 'POST', url: 'https://api.enduva.de/v1/activities' },
      contexts: { runtime: { name: 'node', version: 'v24' } },
      tags: { route: '/v1/activities' },
    });
    expect(scrubbed.request).toEqual({ method: 'POST', url: 'https://api.enduva.de/v1/activities' });
    expect(scrubbed.contexts).toEqual({ runtime: { name: 'node', version: 'v24' } });
    expect(scrubbed.extra).toBeUndefined();
    expect(scrubbed.exception?.values?.[0]).toEqual({
      type: 'Error',
      value: 'token [Filtered] rejected for postgres://[Filtered]@db.example.com/postgres',
      mechanism: { type: 'generic', handled: false },
      stacktrace: { frames: [{ filename: 'app.js', lineno: 3, function: 'save' }] },
    });
    expect(scrubbed.breadcrumbs).toEqual([
      {
        category: 'http',
        type: 'http',
        data: { method: 'GET', url: scrubUrl(signedUrl), status_code: 200 },
      },
    ]);
  });

  test('does not change the input event', () => {
    expect(apiEvent.request?.data).toBe(JSON.stringify(health));
  });
});

describe('scrubBreadcrumb', () => {
  test('drops console breadcrumbs', () => {
    expect(scrubBreadcrumb({ category: 'console', message: 'weight 81.4' })).toBeNull();
  });

  test('strips the query from navigation URLs', () => {
    expect(
      scrubBreadcrumb({ category: 'navigation', data: { from: '/auth/callback#access_token=x', to: '/?code=y' } }),
    ).toEqual({ category: 'navigation', data: { from: '/auth/callback', to: '/' } });
  });
});

describe('scrubString', () => {
  test.each([
    ['GET /v1/x?token=abc failed', 'GET /v1/x?[Filtered] failed'],
    ['Authorization: Bearer abc.def', 'Authorization: Bearer [Filtered]'],
    ['mail runner@example.com', 'mail [Filtered]'],
    ['https://u:p@host/path', 'https://[Filtered]@host/path'],
    ['invalid input syntax for type uuid: "secret-72"', 'invalid input syntax for type uuid: "[Filtered]"'],
    [
      'Unexpected token, "{"weightKg":81" is not valid JSON',
      'Unexpected token, "[Filtered]"weightKg"[Filtered]" is not valid JSON',
    ],
    ['body {"weightKg":81.4,"note":{"x":1}} rejected', 'body {[Filtered]} rejected'],
    ['Why is this null?', 'Why is this null?'],
  ])('%s', (input, expected) => {
    expect(scrubString(input)).toBe(expected);
  });
});

test('privacyOptions turn off default PII and install both hooks', () => {
  expect(privacyOptions).toEqual({
    sendDefaultPii: false,
    beforeSend: scrubEvent,
    beforeBreadcrumb: scrubBreadcrumb,
  });
});
