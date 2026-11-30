import * as z from 'zod';

// Sign in with Apple (task 0.14). Account deletion must revoke the user's Apple authorization (App Review 5.1.1(v)),
// which needs an Apple refresh token for the client ID the user signed in with. Clients hand the server what Apple
// gave them; the server keeps the refresh token encrypted and never returns it.

/** `ios`: the app's bundle ID. `web`: the web Services ID. */
export const AppleClient = z.enum(['ios', 'web']).meta({ id: 'AppleClient' });
export type AppleClient = z.output<typeof AppleClient>;

export const AppleStatus = z
  .strictObject({
    linked: z.boolean().meta({ description: 'The account has a Sign in with Apple identity' }),
    revocable: z.boolean().meta({
      description:
        'The server holds an Apple token, so deleting the account revokes the Apple authorization. If `linked` is true and this is false, re-authenticate with Apple and send the result to `POST /v1/me/apple/tokens` before deleting',
    }),
  })
  .meta({ id: 'AppleStatus' });
export type AppleStatus = z.output<typeof AppleStatus>;

const secret = z.string().min(1).max(4096);

/**
 * Exactly one of `authorizationCode` (native iOS sign-in, web re-auth) or `refreshToken` (the provider refresh token
 * of a web OAuth sign-in, sent by the web server only).
 */
export const AppleTokenGrant = z
  .strictObject({
    client: AppleClient,
    authorizationCode: secret
      .optional()
      .meta({ description: "Apple's `authorizationCode`, unused, at most 5 minutes old" }),
    refreshToken: secret.optional().meta({ description: 'Apple refresh token (web only)' }),
  })
  .refine((grant) => (grant.authorizationCode === undefined) !== (grant.refreshToken === undefined))
  .refine((grant) => grant.refreshToken === undefined || grant.client === 'web')
  .meta({ id: 'AppleTokenGrant' });
export type AppleTokenGrant = z.output<typeof AppleTokenGrant>;
