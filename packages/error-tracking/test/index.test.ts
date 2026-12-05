import type { ErrorEvent } from '@sentry/core';
import { describe, expect, test } from 'vitest';

import { FILTERED, isPublicSharePath, privacyOptions, scrubBreadcrumb, scrubEvent, scrubUrl } from '../src/index.js';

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
      // A linked `cause`: Drizzle's query error lists the bound parameters unquoted.
      {
        type: 'DrizzleQueryError',
        value:
          'Failed query: update "profiles" set "weight_kg" = $1 where "user_id" = $2\nparams: 81.4,runner@example.com',
        mechanism: { type: 'chained', source: 'cause' },
      },
    ],
  },
  contexts: {
    runtime: { name: 'node', version: 'v24' },
    response: { status_code: 500, data: health },
    trace: { trace_id: 't', span_id: 's', data: { 'url.query': 'token=secret' } },
    health,
  },
  tags: { route: '/v1/activities', request_id: 'req-1', link: signedUrl },
  extra: { body: health, password: 'hunter2' },
  breadcrumbs: [
    { category: 'console', message: JSON.stringify(health) },
    {
      category: 'http',
      type: 'http',
      message: 'request body: 173.0291',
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
      '173.0291',
      'params',
      'weight_kg',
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
      tags: { route: '/v1/activities', request_id: 'req-1' },
    });
    expect(scrubbed.tags).toEqual({ route: '/v1/activities', request_id: 'req-1' });
    expect(scrubbed.request).toEqual({ method: 'POST', url: 'https://api.enduva.de/v1/activities' });
    expect(scrubbed.contexts).toEqual({ runtime: { name: 'node', version: 'v24' } });
    expect(scrubbed.extra).toBeUndefined();
    expect(scrubbed.message).toBe(FILTERED);
    expect(scrubbed.logentry).toBeUndefined();
    expect(scrubbed.exception?.values).toEqual([
      {
        type: 'Error',
        value: FILTERED,
        mechanism: { type: 'generic', handled: false },
        stacktrace: { frames: [{ filename: 'app.js', lineno: 3, function: 'save' }] },
      },
      { type: 'DrizzleQueryError', value: FILTERED, mechanism: { type: 'chained', source: 'cause' } },
    ]);
    expect(scrubbed.breadcrumbs).toEqual([
      {
        category: 'http',
        type: 'http',
        data: { method: 'GET', url: scrubUrl(signedUrl), status_code: 200 },
      },
    ]);
  });

  test('replaces UUIDs in URLs', () => {
    expect(scrubUrl('https://ref.supabase.co/auth/v1/admin/users/34D5E942-0A1B-4C2D-8E3F-123456789ABC?x=1')).toBe(
      'https://ref.supabase.co/auth/v1/admin/users/:id',
    );
  });

  test('redacts public share tokens in the request URL and transaction', () => {
    const token = 'a'.repeat(43);
    const scrubbed = scrubEvent({
      type: undefined,
      transaction: `/s/${token}`,
      request: { method: 'GET', url: `https://app.enduva.de/s/${token}?ref=x` },
    });
    expect(scrubbed.transaction).toBe('/s/[redacted]');
    expect(scrubbed.request).toEqual({ method: 'GET', url: 'https://app.enduva.de/s/[redacted]' });
    expect(scrubUrl(`http://api:3000/v1/shares/${token}`)).toBe('http://api:3000/v1/shares/[redacted]');
    // Route templates and other paths stay readable.
    expect(scrubUrl('/v1/shares/:token')).toBe('/v1/shares/:token');
    expect(scrubUrl('/s/$token')).toBe('/s/$token');
    expect(scrubUrl('/settings/sharing')).toBe('/settings/sharing');
  });

  test('redacts share tokens in case and percent-encoded route variants, like the router matches them', () => {
    const token = 'c'.repeat(43);
    const scrubbed = scrubEvent({
      type: undefined,
      transaction: `/%73/${token}`,
      request: { method: 'GET', url: `https://app.enduva.de/S/${token}` },
    });
    expect(scrubbed.transaction).toBe('/%73/[redacted]');
    expect(scrubbed.request).toEqual({ method: 'GET', url: 'https://app.enduva.de/S/[redacted]' });
    expect(scrubUrl(`/%53/${token}/`)).toBe('/%53/[redacted]/');
    expect(scrubUrl(`//s//${token}`)).toBe('//s//[redacted]');
    expect(scrubUrl(`/s%2F${token}`)).toBe('/[redacted]');
    expect(scrubUrl(`/s/%${token}`)).toBe('/s/[redacted]');
    expect(scrubUrl(`https://api.enduva.de/V1/%53hares/${token}`)).toBe('https://api.enduva.de/V1/%53hares/[redacted]');
    expect(scrubUrl(`/v1%2Fshares%2F${token}`)).toBe('/[redacted]');
    // A host named `s` is not a path segment.
    expect(scrubUrl('https://s/settings')).toBe('https://s/settings');
    expect(scrubUrl('/S/$token')).toBe('/S/$token');
  });

  test('isPublicSharePath matches the share route like the router', () => {
    for (const path of ['/s', '/s/', '/s/abc', '/S/abc', '/%73/abc', '/%53', '//s/abc', '/s%2Fabc'])
      expect(isPublicSharePath(path), path).toBe(true);
    for (const path of ['/', '/settings', '/sessions/abc', '/%zz/abc', '/x/s/abc'])
      expect(isPublicSharePath(path), path).toBe(false);
  });

  test('does not change the input event', () => {
    expect(apiEvent.request?.data).toBe(JSON.stringify(health));
  });
});

describe('scrubBreadcrumb', () => {
  test('drops console breadcrumbs', () => {
    expect(scrubBreadcrumb({ category: 'console', message: 'weight 81.4' })).toBeNull();
  });

  test('drops the free-text message, also of http breadcrumbs', () => {
    expect(
      scrubBreadcrumb({ category: 'http', message: 'request body: 173.0291', data: { status_code: 500 } }),
    ).toEqual({ category: 'http', data: { status_code: 500 } });
  });

  test('strips the query from navigation URLs', () => {
    expect(
      scrubBreadcrumb({ category: 'navigation', data: { from: '/auth/callback#access_token=x', to: '/?code=y' } }),
    ).toEqual({ category: 'navigation', data: { from: '/auth/callback', to: '/' } });
  });

  test('redacts share tokens in navigation and fetch breadcrumbs', () => {
    const token = 'b'.repeat(43);
    expect(scrubBreadcrumb({ category: 'navigation', data: { from: '/', to: `/s/${token}` } })).toEqual({
      category: 'navigation',
      data: { from: '/', to: '/s/[redacted]' },
    });
    expect(
      scrubBreadcrumb({ category: 'fetch', data: { method: 'GET', url: `/_serverFn/x?payload=/s/${token}` } }),
    ).toEqual({ category: 'fetch', data: { method: 'GET', url: '/_serverFn/x' } });
    expect(scrubBreadcrumb({ category: 'fetch', data: { url: `https://api.enduva.de/v1/shares/${token}` } })).toEqual({
      category: 'fetch',
      data: { url: 'https://api.enduva.de/v1/shares/[redacted]' },
    });
  });

  test('redacts share tokens in case and percent-encoded breadcrumb URLs', () => {
    const token = 'd'.repeat(43);
    expect(scrubBreadcrumb({ category: 'navigation', data: { from: `/S/${token}`, to: `/%73/${token}` } })).toEqual({
      category: 'navigation',
      data: { from: '/S/[redacted]', to: '/%73/[redacted]' },
    });
    expect(scrubBreadcrumb({ category: 'fetch', data: { url: `http://api:3000/V1/SHARES/${token}` } })).toEqual({
      category: 'fetch',
      data: { url: 'http://api:3000/V1/SHARES/[redacted]' },
    });
  });
});

test('privacyOptions turn off default PII and install both hooks', () => {
  expect(privacyOptions).toEqual({
    sendDefaultPii: false,
    beforeSend: scrubEvent,
    beforeBreadcrumb: scrubBreadcrumb,
  });
});
