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
   first and deletes the consumed code row (which must still exist, see Revocation);
5. returns the tokens and the device ID to the Watch. If any step after 2 fails, the API ends the new session at Auth
   (`logout`, best effort) and answers an error.

**Why on the server and not "token hash to the Watch, the Watch verifies":** the session is registered before any
token leaves the server, so there is never an unregistered Watch session that the device list and the sign-out can't
see, and the one-time token hash never leaves the server. The cost: the Watch's first refresh token passes through the
API (in memory, over TLS, never stored or logged), and Auth counts the verifications against the API's IP
(`rate_limit.token_verifications`, 30 per 5 minutes by default), which is ample for linking Watches but must be raised
if it is ever hit. Generating a magic link replaces a pending magic-link or recovery token of the account: a
password-reset link requested just before linking stops working and must be requested again.

### On the Watch

The Watch keeps its session in **its own Keychain** (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, not synced
or backed up) and refreshes it directly at Auth, exactly like the iPhone (one refresh at a time, rotation), so it works
with the phone off on Wi-Fi or LTE. It accepts a link code only while signed out.

### Revocation

- **Sign-out (or account switch, which signs out first) on the iPhone** calls `POST /v1/devices/revoke-all` before it
  ends its own Auth session. That revokes every active device of the account except the caller's own session and
  deletes pending link codes. The code is deleted first, and a registration needs its consumed code row, so a Watch
  whose exchange races the sign-out either is registered before the revocation (and revoked by it) or fails to
  register. The iPhone also tells the Watch over WatchConnectivity (application context, so it arrives even after a
  disconnect) to wipe.
- **A single device:** `GET /v1/devices` lists active devices, `DELETE /v1/devices/{id}` revokes one.
- **Account deletion** already revokes every device and makes the session check answer `device_revoked` (0.13b).
- A revoked device's session fails the session check on **every** request (`401 device_revoked`), including after an
  access-token refresh at Auth. The Watch wipes its tokens and local account data on `401 device_revoked`, on a
  refresh token Auth rejects, and on the iPhone's wipe message. On the wipe message it first revokes its own device and
  ends its Auth session, best effort.

### Ambiguities resolved to the safer option

- "Revokes all device sessions" is all active devices of the account, not only Watches linked from this iPhone.
- If the iPhone is offline when signing out, the server revocation can't happen; the local sign-out still completes
  (as for the Auth logout) and the Watch is wiped through WatchConnectivity when it next reaches the phone. The device
  list can revoke it at any time.
- `last_seen_at` is set at registration only; updating it per request would add a write to every read (follow-up if
  the device list needs it).

## Consequences

- One more `SECURITY DEFINER` function owned by the migration role; the catalog test pins it.
- `app.device_links` is not exported (hashes of short-lived codes, no data about the user) and goes with the account.
- The real-device checks of the architecture remain manual: setup, token expiry with the phone off, recovery after
  revocation, and a revoked, disconnected Watch with an unexpired token getting no private data.
