/** Injection token: the key Watch session refresh tokens are encrypted with (`APPLE_TOKEN_ENCRYPTION_KEY`). */
export const SESSION_SECRET_KEY = Symbol('enduva.session-secret-key');

/** The context a Watch session's refresh token is encrypted under, besides the user: its device. */
export const deviceSecretContext = (deviceId: string) => `device:${deviceId}`;
