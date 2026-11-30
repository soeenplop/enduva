// The Apple client secret and the token encryption (task 0.14), without a server.
import { generateKeyPairSync } from 'node:crypto';

import { decodeProtectedHeader, jwtVerify } from 'jose';
import { describe, expect, it } from 'vitest';

import { applePrivateKey, clientSecret } from '../src/apple/apple-auth.js';
import { decryptToken, encryptToken } from '../src/apple/token-crypto.js';

describe('clientSecret', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

  it('reads the .p8 as base64 of the PEM (Dokploy) or as the PEM', () => {
    for (const value of [Buffer.from(pem).toString('base64'), pem, pem.replaceAll('\n', '\\n')])
      expect(applePrivateKey(value).asymmetricKeyType).toBe('ec');
  });

  it('is an ES256 JWT for the client ID, valid for five minutes', async () => {
    const now = Date.UTC(2026, 10, 30);
    const secret = await clientSecret({ teamId: 'TEAM123456', keyId: 'KEY1234567', privateKey }, 'de.enduva.web', now);
    expect(decodeProtectedHeader(secret)).toEqual({ alg: 'ES256', kid: 'KEY1234567' });
    const { payload } = await jwtVerify(secret, publicKey, {
      issuer: 'TEAM123456',
      subject: 'de.enduva.web',
      audience: 'https://appleid.apple.com',
      currentDate: new Date(now),
    });
    expect(payload.exp! - payload.iat!).toBe(300);
  });
});

describe('token encryption', () => {
  const key = Buffer.alloc(32, 3);
  const user = '0000000a-0000-4000-8000-00000000000a';

  it('round-trips and never contains the token', () => {
    const value = encryptToken(key, user, 'de.enduva.app', 'refresh-token');
    expect(value).not.toContain('refresh');
    expect(decryptToken(key, user, 'de.enduva.app', value)).toBe('refresh-token');
  });

  it("doesn't decrypt for another user, client ID or key, or a tampered value", () => {
    const value = encryptToken(key, user, 'de.enduva.app', 'refresh-token');
    expect(decryptToken(key, '0000000b-0000-4000-8000-00000000000b', 'de.enduva.app', value)).toBeUndefined();
    expect(decryptToken(key, user, 'de.enduva.web', value)).toBeUndefined();
    expect(decryptToken(Buffer.alloc(32, 4), user, 'de.enduva.app', value)).toBeUndefined();
    expect(decryptToken(key, user, 'de.enduva.app', `${value.slice(0, -2)}AA`)).toBeUndefined();
    expect(decryptToken(key, user, 'de.enduva.app', 'seed-a')).toBeUndefined();
  });
});
