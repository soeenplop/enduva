import { createHash, randomBytes } from 'node:crypto';

import { decryptToken, encryptToken } from '../apple/token-crypto.js';

/** The Hevy variables of the API's and the worker's environment (src/config/env.ts). */
export interface HevyEnv {
  readonly HEVY_KEY_ENCRYPTION_KEY?: Buffer | undefined;
  readonly HEVY_API_URL: string;
}

export interface HevyConfig {
  readonly apiUrl: string;
  readonly encryptionKey: Buffer;
}

/** The Hevy sync's configuration, or undefined if it is off (no encryption key). */
export function hevyConfig(env: HevyEnv): HevyConfig | undefined {
  const encryptionKey = env.HEVY_KEY_ENCRYPTION_KEY;
  return encryptionKey === undefined ? undefined : { apiUrl: env.HEVY_API_URL, encryptionKey };
}

// The API key at rest: AES-256-GCM like the Apple refresh tokens (src/apple/token-crypto.ts), bound to the user and
// to `hevy` as additional authenticated data, so a ciphertext copied to another row or table doesn't decrypt.
const KEY_CONTEXT = 'hevy';

export const encryptApiKey = (config: HevyConfig, userId: string, apiKey: string) =>
  encryptToken(config.encryptionKey, userId, KEY_CONTEXT, apiKey);

/** The key, or undefined if it wasn't encrypted for this user with this key. */
export const decryptApiKey = (config: HevyConfig, userId: string, ciphertext: string) =>
  decryptToken(config.encryptionKey, userId, KEY_CONTEXT, ciphertext);

/**
 * A new webhook token: 256 random bits. The user enters `Bearer <token>` as the webhook's `Authorization` header in
 * Hevy; only its SHA-256 is stored.
 */
export function newWebhookToken(): { authorization: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { authorization: `Bearer ${token}`, hash: webhookTokenHash(token) };
}

export const webhookTokenHash = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex');

/** The URL the user enters as webhook URL in Hevy. */
export const webhookUrl = (apiPublicUrl: string, webhookId: string) =>
  `${apiPublicUrl}/v1/integrations/hevy/webhook/${webhookId}`;
