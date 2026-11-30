import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

// Apple refresh tokens at rest (task 0.14): AES-256-GCM with `APPLE_TOKEN_ENCRYPTION_KEY`. The user and client ID are
// the additional authenticated data, so a ciphertext copied to another row doesn't decrypt.

const VERSION = 'v1';

const aad = (userId: string, clientId: string) => Buffer.from(`${userId}\n${clientId}`, 'utf8');

/** `v1.<iv>.<ciphertext+tag>`, base64url. */
export function encryptToken(key: Buffer, userId: string, clientId: string, token: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(aad(userId, clientId));
  const body = Buffer.concat([cipher.update(token, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return `${VERSION}.${iv.toString('base64url')}.${body.toString('base64url')}`;
}

/** The token, or undefined if the value wasn't encrypted for this user and client ID with this key. */
export function decryptToken(key: Buffer, userId: string, clientId: string, value: string): string | undefined {
  const [version, ivPart, bodyPart, ...rest] = value.split('.');
  if (version !== VERSION || ivPart === undefined || bodyPart === undefined || rest.length > 0) return undefined;
  const iv = Buffer.from(ivPart, 'base64url');
  const body = Buffer.from(bodyPart, 'base64url');
  if (iv.length !== 12 || body.length <= 16) return undefined;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv).setAAD(aad(userId, clientId));
    decipher.setAuthTag(body.subarray(body.length - 16));
    return Buffer.concat([decipher.update(body.subarray(0, body.length - 16)), decipher.final()]).toString('utf8');
  } catch {
    return undefined;
  }
}
