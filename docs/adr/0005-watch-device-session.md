# ADR-0005: Watch device session

- **Status:** Proposed (task 2.8a, issue [#60](https://github.com/soeenplop/enduva/issues/60)). Becomes Accepted when
  the PR merges under the normal merge rules ([`AGENTS.md` → Merging](../../AGENTS.md#merging), W12).
- **Date:** 2026-12-06
- **Decisions affected:** T7, T8 ([`00-decisions.md`](../plan/00-decisions.md));
  [`02-architecture.md` → Watch credentials](../plan/02-architecture.md#watch-credentials)

## Context

The Watch logs workouts with the phone switched off (T7, T8), so it needs its own API credentials. Its keychain is
separate from the iPhone's, so it can't share the iPhone's Supabase session. The architecture fixes the outline: the
signed-in iPhone requests a short-lived, single-use link code (`POST /v1/devices/link`) and hands it to the Watch over
WatchConnectivity; the Watch exchanges it (`POST /v1/devices/exchange`) for its **own** Supabase session, registered in
`app.devices`; sign-out on the iPhone revokes it and wipes the Watch. This ADR decides how the session is minted and
the rules around the code and the revocation.

## Decision

### Link code

- 32 random bytes, base64url (43 characters): unguessable, so the throttle only limits load. The database stores only
  its SHA-256 (hex) in `app.device_links`, never the code.
- **Expiry two minutes after creation, set by the database** (the API can't choose or extend it, there is no `UPDATE`
  grant). WatchConnectivity delivers it within seconds; a Watch that gets a stale code asks for a new one.
- **Single use:** `app.consume_device_link()` marks it consumed in one statement, only if it is unconsumed and
  unexpired; concurrent exchanges serialise on the row and only one wins. A code of a deleted, banned or
  deletion-pending account is used up and refused. Unknown, used, expired and refused codes all answer the same
  `400 link_code_invalid`.
- A new code **replaces** the account's earlier codes (they are deleted), so at most one is pending.
- A code is **bound to the iPhone session that created it** (`auth_session_id`): it only redeems while that session
  still exists and hasn't expired at Auth. A sign-out at Auth therefore ends the code even when the API never got the
  revoke-all (offline, or a code created concurrently with it). Registration checks it again (see Minting), so a
  sign-out while the Watch's session is minted also ends the code.
- Creating a code, registering a Watch and revoking devices **serialise per account** (a transaction-scoped advisory
  lock on the user ID), so concurrent requests can't leave two pending codes, slip a code past a revoke-all, or exceed
  the Watch limit.
- Only a session that isn't itself a Watch may create a code (`403 forbidden`), and at most five Watch devices may be
  active per account (`409 device_limit`): a stolen Watch token can't fan out into more long-lived sessions.
- Both endpoints are throttled per client IP. Responses carry `Cache-Control: no-store`; codes and tokens are never
  logged.

### Minting the Watch's session (server side)

The exchange is public (the Watch has no session yet). The API:

1. consumes the code (`app.consume_device_link()`, owned by the migration role because it finds a code across users
   and reads the account's email and status in `auth.users`);
2. mints a **new Supabase session** for that user with Auth's Admin API: `POST /auth/v1/admin/generate_link`
   (`type: magiclink`, no email is sent) and immediately `POST /auth/v1/verify` with the returned token hash. Auth
   creates a session with its own `session_id` and rotating refresh token;
3. verifies the new access token like any other (JWKS, issuer, audience, claims) and checks its `sub` is the code's
   user;
4. registers it as a `watch` device **as that user**, in a transaction that runs the normal session and account check
   first, then takes the account-status lock (shared, the lock account deletion takes exclusively) and the account's
   device lock, deletes the consumed code row (which must still exist, see Revocation) and checks again that the
   iPhone session that created the code still exists and the account is active with no deletion requested
   (`app.lock_device_link_issuer()`). That check takes a key-share lock on the iPhone's `auth.sessions` row, so an
   Auth logout of that session waits for the registration to commit. A deletion or iPhone sign-out therefore either
   happens before the registration, which then fails with `400 link_code_invalid`, or after it, and revokes the
   Watch like any other linked one;
5. returns the tokens and the device ID to the Watch. If any step after 2 fails, the API ends the new session at Auth
   (`logout`, best effort) and answers an error.

**Why on the server and not "token hash to the Watch, the Watch verifies":** the session is registered before any
token leaves the server, so there is never an unregistered Watch session that the device list and the sign-out can't
see, and the one-time token hash never leaves the server. The cost: the Watch's first refresh token passes through the
API (in memory, over TLS, never stored or logged), and Auth counts the verifications against the API's IP
(`rate_limit.token_verifications`, 30 per 5 minutes by default). That pools all Watch links into one Auth bucket: once
it is exhausted, every link fails with `503 device_link_unavailable` until the window passes, whoever caused it (the
API's own per-IP throttle of 10 exchanges a minute bounds a single client). 30 per 5 minutes is ample for linking
Watches now; if it is ever hit, the fix is to raise the limit or to keep per-user IP quotas by forwarding the client
IP with `Sb-Forwarded-For` (needs a secret API key and the hosted project's opt-in, and the value must come from the
API's trusted client-IP resolution, `src/client-ip.ts`, never from a raw request header). Generating a magic link replaces a pending magic-link or recovery token of the account: a
password-reset link requested just before linking stops working and must be requested again.

### What the Watch's session can do at Auth

The minted session is a regular Supabase Auth session (`aal1`, signed in by magic link). The API's own restriction
(`403 forbidden` on `POST /v1/devices/link`) only covers the API. At Auth, whoever holds the Watch's tokens can do what
any session of the account can:

- **set a new password** (`PUT /auth/v1/user`). Auth doesn't ask a magic-link session for the current password, and
  `secure_password_change` exempts sessions younger than 24 hours. A password set this way **survives the Watch's
  revocation**. Auth also signs out every other session of the account when the password changes, so the iPhone is
  signed out and the user notices;
- sign out the account's other sessions (`POST /auth/v1/logout?scope=global|others`) or enrol an MFA factor.

Changing the email address needs confirmation from both addresses (`double_confirm_changes`), and manual identity
linking is off, so neither works with the tokens alone.

**What is enforced server side:** the Watch app never calls these endpoints, and the tokens live in a device-only
Keychain item, so this needs code execution on the Watch or a leaked token. Once a device is revoked (single
revocation, the iPhone's sign-out, account deletion), the database deletes its session at Auth in the revoking
transaction (see Revocation): from then on Auth refuses its access token on every endpoint and its refresh token, so a
revoked Watch can't change anything at Auth.

**Residual risk, accepted:** while a Watch is linked, a holder of its tokens can set a password before it is revoked.
That is the same power the iPhone's own session has, and the iPhone's tokens are the more exposed of the two. A hard
boundary needs a credential Auth itself restricts: Supabase's OAuth-server sessions are refused on `/user`, `/factors`
and `/logout`, and an API-issued Watch token would never reach Auth. Both mean a different session model and are a
follow-up ([#406](https://github.com/soeenplop/enduva/issues/406)), as is Auth's `password_changed` notification email
(a hosted-project setting). **The lead, not the owner, accepted this residual risk** for G1 under W12 (Sol reviewed it
in PR #400); the owner can overrule it at any time, and #406 tracks the hard boundary.

### On the Watch

The Watch keeps its session in **its own Keychain** (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, not synced
or backed up) and refreshes it directly at Auth, exactly like the iPhone (one refresh at a time, rotation), so it works
with the phone off on Wi-Fi or LTE. It accepts a link code only while signed out, and only if the iPhone created it
after the latest sign-out the Watch has heard of. It records every sign-out it receives, also while unlinked, and
checks again before adopting the tokens of an exchange: if a sign-out arrived meanwhile, it ends that session at Auth
instead of keeping it.

**Linking needs an action on the iPhone.** The iPhone hands out a code only in a short linking window (two minutes)
that the user opens there: by signing in, or with "Connect Apple Watch" in the profile, and **only one code per
window** (if creating it fails, the window stays open). A Watch asking for a code outside that window, or after its
code went out, gets none. The window also closes when the iPhone's session ends (sign-out, account switch, or the API
refusing it), before the sign-out's server calls. So a revoked or wiped Watch that reconnects stays signed out until
the user links it again on the iPhone, also when it was revoked (on any device) while the window that linked it would
still be open.

### Revocation

- **Sign-out (or account switch, which signs out first) on the iPhone** calls `POST /v1/devices/revoke-all` before it
  signs out at Auth. In one transaction that deletes pending link codes, revokes every other active device of the
  account and **ends the calling session at Auth** (`app.end_current_session()`). The code is deleted first, and a
  registration needs its consumed code row, so a Watch whose exchange races the sign-out either is registered before
  the revocation (and revoked by it) or fails to register. Because the calling session ends in the same commit, it
  can't create or complete another link between the revoke-all and its Auth logout (which then has nothing to end,
  and the iPhone ignores its `session_not_found`). The iPhone has closed its linking window before the revoke-all. The iPhone also tells the Watch over WatchConnectivity (application context, so it arrives even after a
  disconnect) to wipe. It keeps the sign-out (with its original time) until WatchConnectivity has accepted it, and
  publishes it again when the session activates or the Watch app becomes available, so a sign-out before activation or
  a failed update isn't lost; the original time keeps a retried wipe from wiping a newer link.
- **A single device:** `GET /v1/devices` lists active devices, `DELETE /v1/devices/{id}` revokes one.
- **Account deletion** already revokes every device and makes the session check answer `device_revoked` (0.13b).
- **Revoking a device ends its session at Auth.** A trigger on `app.devices` (`app.end_revoked_device_session()`,
  SECURITY DEFINER, owned by the migration role) deletes the device's row in `auth.sessions` when `revoked_at` is set,
  in the same transaction; its refresh tokens go with it (foreign-key cascade). Only revoked devices' sessions end:
  a single revocation ends that device's session, which is the caller's own when the Watch revokes itself on a wipe;
  account deletion ends every registered device's session; revoke-all ends every other device's session and, as
  above, the caller's. Unregistered sessions of the account (e.g. another signed-in iPhone or the web) stay.
- A revoked device's session fails the session check on **every** request (`401 device_revoked`; the check looks at the
  device row before the Auth session), and Auth refuses its refresh token. The Watch wipes its tokens and local account data on `401 device_revoked`, on a
  refresh token Auth rejects, and on the iPhone's wipe message. On the wipe message it clears its Keychain, then revokes
  its own device (`DELETE /v1/devices/{id}`, which also ends its Auth session) and signs out at Auth, best effort, so
  a Watch wiped while the iPhone's revoke-all couldn't run doesn't keep an active device that counts towards the
  limit.

### Ambiguities resolved to the safer option

- "Revokes all device sessions" is all active devices of the account, not only Watches linked from this iPhone.
- If the iPhone is offline when signing out, the server revocation can't happen; the local sign-out still completes
  (as for the Auth logout) and the Watch is wiped through WatchConnectivity when it next reaches the phone. The device
  list can revoke it at any time.
- `last_seen_at` is set at registration only; updating it per request would add a write to every read (follow-up if
  the device list needs it).

## Consequences

- Four more `SECURITY DEFINER` functions owned by the migration role (the consume, the revocation trigger, the
  registration's issuer check and the sign-out's session end); the catalog test pins them.
- `app.device_links` is not exported (hashes of short-lived codes, no data about the user) and goes with the account.
- The real-device checks of the architecture remain manual: setup, token expiry with the phone off, recovery after
  revocation, and a revoked, disconnected Watch with an unexpired token getting no private data.
