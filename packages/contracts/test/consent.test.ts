import { describe, expect, it } from 'vitest';

import { consentPurposes, consentVersions, ConsentUpdate } from '../src/index.js';

describe('PUT /v1/me/consents/{purpose} body', () => {
  it('grants with a version and withdraws without one', () => {
    expect(ConsentUpdate.safeParse({ granted: true, consentVersion: 'v1', source: 'web' }).success).toBe(true);
    expect(ConsentUpdate.safeParse({ granted: false, source: 'ios' }).success).toBe(true);
  });

  it.each([
    { granted: true, source: 'web' },
    { granted: false, consentVersion: 'v1', source: 'web' },
    { granted: true, consentVersion: 'v1' },
    { granted: true, consentVersion: 'v1', source: 'android' },
    { granted: true, consentVersion: '', source: 'web' },
    { granted: 'yes', consentVersion: 'v1', source: 'web' },
    { granted: false, source: 'web', extra: 1 },
  ])('refuses %j', (body) => {
    expect(ConsentUpdate.safeParse(body).success).toBe(false);
  });

  it('has a current text version for every purpose', () => {
    for (const purpose of consentPurposes) expect(consentVersions[purpose]).toMatch(/\S/);
  });
});
