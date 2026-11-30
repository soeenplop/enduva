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
 * authorization is revoked or can't be anymore: Apple calls the token invalid, or it doesn't decrypt (another key,
 * nothing Apple would accept). Throws, so the purge stays pending and retries, if Apple isn't configured or fails.
 */
export function appleTokenRevoker(
  config: AppleConfig | undefined,
): (userId: string, token: StoredAppleToken) => Promise<void> {
  return async (userId, { clientId, ciphertext }) => {
    if (config === undefined) throw new AppleAuthError(503, 'not_configured');
    const refreshToken = decryptToken(config.encryptionKey, userId, clientId, ciphertext);
    if (refreshToken === undefined) return;
    try {
      await config.auth.revoke(clientId, refreshToken);
    } catch (error) {
      if (error instanceof AppleAuthError && error.invalidGrant) return;
      throw error;
    }
  };
}
