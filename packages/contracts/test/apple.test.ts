import { describe, expect, it } from 'vitest';

import { AppleTokenGrant } from '../src/index.js';

describe('POST /v1/me/apple/tokens body', () => {
  it.each([
    { client: 'ios', authorizationCode: 'c' },
    { client: 'web', authorizationCode: 'c' },
    { client: 'web', refreshToken: 'r' },
  ])('accepts %j', (body) => {
    expect(AppleTokenGrant.safeParse(body).success).toBe(true);
  });

  it.each([
    { client: 'ios' },
    { client: 'ios', refreshToken: 'r' },
    { client: 'web', authorizationCode: 'c', refreshToken: 'r' },
    { client: 'android', authorizationCode: 'c' },
    { client: 'ios', authorizationCode: '' },
    { client: 'ios', authorizationCode: 'c', extra: 1 },
  ])('refuses %j', (body) => {
    expect(AppleTokenGrant.safeParse(body).success).toBe(false);
  });
});
