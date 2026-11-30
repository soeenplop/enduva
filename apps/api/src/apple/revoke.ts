import { AppleAuthError } from './apple-auth.js';
import type { AppleConfig } from './apple-config.js';
import { decryptToken } from './token-crypto.js';

/** A row of app.apple_tokens as the purge reads it. */
export interface StoredAppleToken {
  readonly clientId: string;
  readonly ciphertext: string;
}

/**
 * Revokes one stored Apple token with its own client ID (TN3194), for the account purge. Resolves when the
 * authorization is revoked or can't be anymore (Apple calls the token invalid). Throws, so the purge stays pending,
 * keeps the token and retries, if Apple isn't configured or fails, or if the token doesn't decrypt: a wrong
 * `APPLE_TOKEN_ENCRYPTION_KEY` must not cost the only copy of the token; with the right key the retry succeeds.
 */
export function appleTokenRevoker(
  config: AppleConfig | undefined,
): (userId: string, token: StoredAppleToken) => Promise<void> {
  return async (userId, { clientId, ciphertext }) => {
    if (config === undefined) throw new AppleAuthError(503, 'not_configured');
    const refreshToken = decryptToken(config.encryptionKey, userId, clientId, ciphertext);
    if (refreshToken === undefined) throw new AppleAuthError(500, 'token_unreadable');
    try {
      await config.auth.revoke(clientId, refreshToken);
    } catch (error) {
      if (error instanceof AppleAuthError && error.invalidGrant) return;
      throw error;
    }
  };
}
