// Revoking a stored Apple token (task 0.14) against the Apple stub: the right client ID and secret, and which
// failures keep the purge pending.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { RetryBackoff } from '../src/account-deletion/purge.js';
import { appleConfig } from '../src/apple/apple-config.js';
import { appleTokenRevoker } from '../src/apple/revoke.js';
import { encryptToken } from '../src/apple/token-crypto.js';
import { type AppleStub, ENCRYPTION_KEY, KEY_ID, P8_BASE64, startAppleStub, TEAM_ID } from './apple-stub.js';

const USER = '0000000a-0000-4000-8000-00000000000a';

describe('appleTokenRevoker', () => {
  let apple: AppleStub;
  let revoke: ReturnType<typeof appleTokenRevoker>;
  const key = Buffer.from(ENCRYPTION_KEY, 'base64');
  const stored = (clientId: string, token: string) => ({
    clientId,
    ciphertext: encryptToken(key, USER, clientId, token),
  });

  beforeAll(async () => {
    apple = await startAppleStub();
    revoke = appleTokenRevoker(
      appleConfig({
        APPLE_SIGNIN_TEAM_ID: TEAM_ID,
        APPLE_SIGNIN_KEY_ID: KEY_ID,
        APPLE_SIGNIN_P8: P8_BASE64,
        APPLE_TOKEN_ENCRYPTION_KEY: key,
        APPLE_AUTH_URL: apple.url,
      }),
    );
  });
  afterAll(() => apple.close());
  beforeEach(() => {
    apple.calls.length = 0;
    apple.revokeStatus = 200;
  });

  it('revokes with the client ID the token was stored for, signed for that client', async () => {
    await revoke(USER, stored('de.enduva.app', 'ios-token'));
    await revoke(USER, stored('de.enduva.web', 'web-token'));
    expect(apple.calls.map((call) => [call.path, call.clientId, call.fields['token']])).toEqual([
      ['/auth/revoke', 'de.enduva.app', 'ios-token'],
      ['/auth/revoke', 'de.enduva.web', 'web-token'],
    ]);
  });

  it('fails while Apple fails or is not configured, so the purge retries', async () => {
    apple.revokeStatus = 503;
    await expect(revoke(USER, stored('de.enduva.app', 't'))).rejects.toMatchObject({ name: 'AppleAuthError' });
    await expect(appleTokenRevoker(undefined)(USER, stored('de.enduva.app', 't'))).rejects.toMatchObject({
      code: 'not_configured',
    });
  });

  it('fails, keeping the token for a retry, when it was encrypted with another key', async () => {
    const otherKey = Buffer.alloc(32, 9);
    const ciphertext = encryptToken(otherKey, USER, 'de.enduva.app', 'ios-token');
    await expect(revoke(USER, { clientId: 'de.enduva.app', ciphertext })).rejects.toMatchObject({
      code: 'token_unreadable',
    });
    expect(apple.calls).toEqual([]);
  });

  it("logs only Apple's own error codes", async () => {
    apple.revokeStatus = 500;
    // The stub answers `server_error`, which isn't one of the OAuth codes Apple documents for these endpoints.
    await expect(revoke(USER, stored('de.enduva.app', 't'))).rejects.toMatchObject({ code: 'unexpected_response' });
  });
});

describe('RetryBackoff', () => {
  it('backs a failing user off for 1, 2, 4 … minutes up to an hour, and forgets them on success', () => {
    let now = 0;
    const backoff = new RetryBackoff(() => now);
    backoff.failed('a');
    expect(backoff.waiting()).toEqual(['a']);
    now = 60_000;
    expect(backoff.waiting()).toEqual([]);
    backoff.failed('a');
    now = 60_000 + 119_999;
    expect(backoff.waiting()).toEqual(['a']);
    for (let i = 0; i < 10; i++) backoff.failed('a');
    now += 3_600_000;
    expect(backoff.waiting()).toEqual([]);
    backoff.failed('b');
    backoff.succeeded('b');
    expect(backoff.waiting()).toEqual([]);
  });
});
