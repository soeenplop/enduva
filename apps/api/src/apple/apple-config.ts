import { AppleAuth, applePrivateKey } from './apple-auth.js';

/** The Apple variables of the API's and the worker's environment (src/config/env.ts). */
export interface AppleEnv {
  readonly APPLE_SIGNIN_TEAM_ID?: string | undefined;
  readonly APPLE_SIGNIN_KEY_ID?: string | undefined;
  readonly APPLE_SIGNIN_P8?: string | undefined;
  readonly APPLE_TOKEN_ENCRYPTION_KEY?: Buffer | undefined;
  readonly APPLE_AUTH_URL: string;
}

export interface AppleConfig {
  readonly auth: AppleAuth;
  readonly encryptionKey: Buffer;
}

/** Sign in with Apple's server side, or undefined if it isn't configured (the env schema allows all or none). */
export function appleConfig(env: AppleEnv): AppleConfig | undefined {
  const { APPLE_SIGNIN_TEAM_ID: teamId, APPLE_SIGNIN_KEY_ID: keyId, APPLE_SIGNIN_P8: p8 } = env;
  const encryptionKey = env.APPLE_TOKEN_ENCRYPTION_KEY;
  if (teamId === undefined || keyId === undefined || p8 === undefined || encryptionKey === undefined) return undefined;
  return {
    auth: new AppleAuth({ teamId, keyId, privateKey: applePrivateKey(p8) }, env.APPLE_AUTH_URL),
    encryptionKey,
  };
}
