// Short-lived API upload links for meal photos (#479): hosted Supabase fixes `createSignedUploadUrl` at 2 hours,
// which would let an old URL recreate a photo after recognition finished or after account deletion. Instead, the API
// mints a short-lived HMAC-signed URL pointing at `PUT /v1/ai/nutrition/recognitions/:id/photo?token=…`, which
// verifies the token, session, account, consents and `awaiting_upload` state before writing to Storage once.
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';

/** How long a meal-photo upload URL stays valid. Retrying `POST /recognitions` with the same id mints a fresh one. */
export const MEAL_PHOTO_UPLOAD_TTL_MINUTES = 5;
/**
 * A photo recognition may be submitted until this many minutes after it was created (the upload URL's lifetime + 15).
 * Abandoned uploads release their quota reservation at this exact deadline.
 */
export const RECOGNITION_SUBMIT_DEADLINE_MINUTES = MEAL_PHOTO_UPLOAD_TTL_MINUTES + 15;

const VERSION = 'v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TOKEN_LENGTH = 512;
const PHOTO_UPLOAD_PATH = /^\/[^/]+\/photo$/;

export interface MealPhotoUploadClaims {
  readonly userId: string;
  readonly sessionId: string;
  readonly recognitionId: string;
  /** Expiry time as Unix epoch seconds. */
  readonly expiresAt: number;
}

/** Derives a domain-separated 32-byte HMAC key from the server secret (never the raw secret itself). */
export function mealPhotoUploadKey(secret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, '', 'enduva:meal-photo-upload:v1', 32));
}

/** Signs a short-lived upload token bound to one user, session and recognition. */
export function signMealPhotoUploadToken(key: Buffer, claims: MealPhotoUploadClaims): string {
  const body = Buffer.from(
    `${VERSION}.${claims.userId.toLowerCase()}.${claims.sessionId.toLowerCase()}.${claims.recognitionId.toLowerCase()}.${claims.expiresAt}`,
    'utf8',
  ).toString('base64url');
  const mac = createHmac('sha256', key).update(body).digest('base64url');
  return `${body}.${mac}`;
}

/** Verifies the token's MAC, format, recognition binding and expiry; returns `undefined` on any mismatch. */
export function verifyMealPhotoUploadToken(
  key: Buffer,
  token: string,
  expectedRecognitionId: string,
  nowMs = Date.now(),
): MealPhotoUploadClaims | undefined {
  if (token.length === 0 || token.length > MAX_TOKEN_LENGTH) return undefined;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot === token.length - 1 || token.indexOf('.', dot + 1) !== -1) return undefined;
  const body = token.slice(0, dot);
  const mac = token.slice(dot + 1);
  const presented = Buffer.from(mac, 'base64url');
  const expected = createHmac('sha256', key).update(body).digest();
  if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) return undefined;
  if (presented.toString('base64url') !== mac) return undefined;
  const decoded = Buffer.from(body, 'base64url').toString('utf8');
  const parts = decoded.split('.');
  if (parts.length !== 5) return undefined;
  const [version, userId, sessionId, recognitionId, expText] = parts as [string, string, string, string, string];
  if (version !== VERSION) return undefined;
  if (!UUID.test(userId) || !UUID.test(sessionId) || !UUID.test(recognitionId)) return undefined;
  if (recognitionId.toLowerCase() !== expectedRecognitionId.toLowerCase()) return undefined;
  if (!/^\d+$/.test(expText)) return undefined;
  const expiresAt = Number(expText);
  if (!Number.isSafeInteger(expiresAt) || expiresAt * 1000 <= nowMs) return undefined;
  return {
    userId: userId.toLowerCase(),
    sessionId: sessionId.toLowerCase(),
    recognitionId: recognitionId.toLowerCase(),
    expiresAt,
  };
}

/** Builds the short-lived API upload URL for a recognition's meal photo. */
export function mealPhotoUploadUrl(apiPublicUrl: string, recognitionId: string, token: string): string {
  return `${apiPublicUrl}/v1/ai/nutrition/recognitions/${recognitionId.toLowerCase()}/photo?token=${encodeURIComponent(token)}`;
}

/**
 * CORS for `PUT /v1/ai/nutrition/recognitions/:id/photo` only: the web app uploads directly from the browser with
 * `credentials: 'omit'` and the short-lived signed URL token (no cookies or bearer token). Other recognition routes
 * carry no CORS headers.
 */
export function mealPhotoUploadCors(): RequestHandler {
  return (request, response, next) => {
    if (!PHOTO_UPLOAD_PATH.test(request.path)) return next();
    response.setHeader('Access-Control-Allow-Origin', '*');
    if (request.method !== 'OPTIONS') return next();
    response.setHeader('Access-Control-Allow-Methods', 'PUT');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    response.setHeader('Access-Control-Max-Age', '600');
    response.status(204).end();
  };
}
