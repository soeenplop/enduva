# @enduva/api

The NestJS API (REST under `/v1`) and the worker entrypoint. NestJS 12 runs as ES modules, compiled by SWC with
legacy decorators and decorator metadata, and type-checked by TypeScript 7 `tsc --noEmit`. There is no Nest CLI
([ADR-0001](../../docs/adr/0001-typescript-7-toolchain.md)).

## Scripts

| Script | What it does |
| --- | --- |
| `pnpm build` | SWC: `src` → `dist` (`dist/main.js`, `dist/worker.js`), preset `@enduva/config/swc/nest.json` |
| `pnpm dev` | Builds the workspace packages it depends on (e.g. `@enduva/db`, whose runtime entry is `dist/`) and itself once, then runs `swc --watch` and `node --watch dist/main.js`, reading `apps/api/.env` if it exists |
| `pnpm start` | `node dist/main.js` (production entrypoint) |
| `pnpm start:worker` | `node dist/worker.js`, the pg-boss worker (see Worker) |
| `pnpm generate` | Writes [`openapi.json`](openapi.json) from `@enduva/contracts` (needs its build; Turbo builds it first) |
| `pnpm typecheck` | `tsc -p tsconfig.json` (TS 7, no emit) |
| `pnpm lint` | oxlint, type-aware, shared config |
| `pnpm test` | Vitest through SWC (`@enduva/config/vitest/nest`); needs `pnpm build` first, which Turbo does |

The root `pnpm build|typecheck|lint|test` run these through Turbo. `pnpm test:negative` at the root also checks the
fixtures in [`negative/`](negative): each must fail `tsc` or oxlint with exactly the diagnostic in its header.

## Environment

Validated with Zod at boot ([`src/config/env.ts`](src/config/env.ts)). A missing or invalid value stops the
process with exit code 1 and a list of the offending variable names (never their values). Copy
[`.env.example`](.env.example) to `.env` for local development.

| Variable | Default | Notes |
| --- | --- | --- |
| `DATABASE_URL` | required | The application database ([ADR-0010](../../docs/adr/0010-self-hosted-postgres.md)) as `enduva_api_login`, locally `postgresql://enduva_api_login:enduva-local-api@127.0.0.1:54340/enduva`. Any other user is refused, and so is any query parameter but `sslmode`, `sslrootcert` and `uselibpqcompat` (node-postgres lets `?user=` or `?options=` override the URL). Readiness also checks `current_user` |
| `DATABASE_POOL_MAX` | `10` | Pool size per process (06-deployment → Connection budget) |
| `DATABASE_CONNECT_TIMEOUT_MS` | `5000` | How long a checkout may wait for a connection, queued or new, before it fails |
| `NODE_ENV` | `development` | `development`, `test` or `production` |
| `HOST` / `PORT` | `0.0.0.0` / `3000` | |
| `LOG_LEVEL` | `info` | pino level, or `silent` |
| `INTERNAL_CLIENT_IP_SECRET` | empty | Shared with the web server (32+ characters): with it, a forwarded visitor IP counts for throttling (see Client IPs). Empty ignores forwarded IPs. Never logged |
| `TRUST_PROXY` | empty | Comma-separated IPs/CIDRs of the ingress peers whose `X-Forwarded-For` is honoured: Traefik's own address(es), or a subnet that only trusted proxies can join. **Not** the subnet of Dokploy's `dokploy-network`, `uniquelocal` or `linklocal` (see Client IPs). Empty trusts none. No hop counts |
| `THROTTLE_LIMIT` / `THROTTLE_TTL_SECONDS` | `100` / `60` | Requests per client IP **and endpoint** per window (see Throttling) |
| `AUTH_ISSUER` | required | Supabase Auth issuer, compared exactly with a token's `iss`: `https://<project-ref>.supabase.co/auth/v1`, locally `http://127.0.0.1:54321/auth/v1`. https only, except on a loopback host; no trailing slash. The JWKS comes from `<issuer>/.well-known/jwks.json` |
| `AUTH_USERS_CREATED_AFTER` | unset | Cutover guard (ADR-0010 → Cutover, [cutover runbook](../../docs/runbooks/cutover.md)): an ISO time with offset. While set, the session check refuses every Auth user created at or before it with `401 unauthorized`, so no account from before the switch writes into the new database. Empty or unset: off |
| `GLITCHTIP_DSN` | empty | DSN of the GlitchTip `api` project. Empty or unset turns error tracking off (see Error tracking) |
| `SUPABASE_URL` + `SUPABASE_SECRET_KEY` | unset | Supabase project URL and secret key, set together, for Storage: the API streams data exports to their owner (see Data export). Unset: downloads answer `503 storage_unavailable`. The key is never logged |
| `AUTH_SECRET_KEY` | `SUPABASE_SECRET_KEY` | Secret key the API calls Supabase Auth with at `AUTH_ISSUER` (session check, revocation mirror, deletion mark, share owners; ADR-0010). One of the two is required in production; without either, every authenticated request answers `503 auth_unavailable`. Never logged |
| `APPLE_SIGNIN_TEAM_ID`, `APPLE_SIGNIN_KEY_ID`, `APPLE_SIGNIN_P8`, `APPLE_TOKEN_ENCRYPTION_KEY` | unset | Sign in with Apple, set together (see Sign in with Apple). The `.p8` is base64 of the PEM; the token key is 32 bytes, base64. Unset: `POST /v1/me/apple/tokens` answers `503 apple_unavailable`. Never logged |
| `APPLE_IOS_CLIENT_ID` / `APPLE_WEB_CLIENT_ID` | `de.enduva.app` / `de.enduva.web` | Apple client IDs: the bundle ID and the web Services ID |
| `APPLE_WEB_REDIRECT_URI` | `https://app.enduva.de/auth/apple` | Return URL of the web re-auth, registered on the Services ID |
| `APPLE_AUTH_URL` | `https://appleid.apple.com` | Apple's auth server (a stub in tests) |
| `TURNSTILE_SECRET` + `RESEND_API_KEY` | unset | Contact form (`POST /v1/contact`, #281), set together: Turnstile widget secret and sending-only Resend API key. Unset: answers `503 contact_unavailable`. Never logged |
| `CONTACT_TO` / `CONTACT_FROM` | `hello@binda.one` / `Enduva <noreply@enduva.de>` | Recipient inbox and verified Resend sender for `POST /v1/contact`; the user's address goes into `Reply-To` |
| `CONTACT_ORIGINS` | `https://enduva.de` | Comma-separated exact origins allowed by CORS on `/v1/contact` (scheme, host and optional port; no path or trailing slash) |
| `HEVY_KEY_ENCRYPTION_KEY` | unset | Hevy sync (see Hevy sync): AES-256 key for the stored Hevy API keys, 32 bytes, base64. Unset or empty: the sync is off and `PUT /v1/integrations/hevy` answers `503 hevy_unavailable`. API and worker. Never logged |
| `HEVY_API_URL` | `https://api.hevyapp.com` | Hevy's public API (a fake in tests). API and worker |
| `API_PUBLIC_URL` | `https://api.enduva.de` | The API's public URL without a trailing slash: the base of Hevy webhook URLs and short-lived meal-photo upload links |
| `AUTH_JWT_ALGORITHM` | `ES256` | The one asymmetric algorithm the project signs access tokens with: `ES256` or `RS256`. HS256 and `none` are never accepted |

Locally, start the application database and the Supabase stack (Auth, Storage) with `pnpm --filter @enduva/db db:start`
([`packages/db`](../../packages/db/README.md)).
Never point a local process at a hosted project.

## Worker

`dist/worker.js` runs [pg-boss](https://github.com/timgit/pg-boss) jobs from the same image
([`src/worker.ts`](src/worker.ts)). Its environment is `DATABASE_URL`, `DATABASE_POOL_MAX` (default `5`),
`AUTH_USERS_CREATED_AFTER` (the cutover guard: while set, the Storage sweeps that delete objects no row names are paused,
[`src/storage/sweeps.ts`](src/storage/sweeps.ts)),
`SUPABASE_URL` + `SUPABASE_SECRET_KEY` (see Account deletion), the four Apple variables above and `APPLE_AUTH_URL`
(see Sign in with Apple), `HEVY_KEY_ENCRYPTION_KEY` and `HEVY_API_URL` (see Hevy sync), `GLITCHTIP_DSN` (its own `worker` project), `NODE_ENV` and `LOG_LEVEL`, validated like the API's. `DATABASE_URL`
must connect to the application database as `enduva_worker_login`; each connection switches to `enduva_worker` once and
keeps that role for its session. Locally `postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:54340/enduva`.

- The `pgboss` schema and its queues come from a migration
  ([`20261214020200_baseline_job_queue.sql`](../../db/migrations/20261214020200_baseline_job_queue.sql)). The worker starts pg-boss
  with `migrate: false` and only reads and writes jobs. A pg-boss upgrade that changes its schema version needs a
  new migration in the same PR.
- At every start it enqueues one job on the `smoke` queue and consumes it. The deploy smoke test checks that a
  `smoke` job completed after the deploy (0.12c).
- **Account deletion** (0.13b, [`src/account-deletion`](src/account-deletion)): `DELETE /v1/me` records the
  deletion in `app.account_deletions` and revokes the account's devices; from that commit on the session check
  refuses every token of the account. The worker picks up pending deletions at start and every 15 s and purges each:
  it deletes the user's jobs (a running one keeps only `{userId}`, and the deletion stays pending until no job of the
  user is left), their rows (cascade from `profiles`) and Storage objects (everything under `<user_id>/` in every
  bucket, exports included, [`src/storage`](src/storage)), hard-deletes
  the Auth user through the Admin API and stamps `completed_at`. Every step is idempotent, so a failed purge is
  retried on the next run. It needs `SUPABASE_URL` (`https://<project-ref>.supabase.co`) and `SUPABASE_SECRET_KEY`
  (never logged), set together; without them the worker runs no deletions and says so at start. Locally:
  `SUPABASE_URL=http://127.0.0.1:54321` and the `SECRET_KEY` from `supabase status`.
- **Privacy event log** (G1.3, [ADR-0007](../../docs/adr/0007-privacy-event-log.md), ADR-0010 → Privacy log,
  [`src/privacy-log`](src/privacy-log)): account deletions, consent changes and health-data purges are appended to
  `privacy_log.events` in the transaction that makes the change, so there is never one without the other. The table
  is append-only for everyone (its owner included); the API and the worker roles may only insert and read. Changes
  of one user's purpose are serialised (a transaction advisory lock), so the log's order is the order they took
  effect in. A deletion has one event per user (a name-based ID).
- **Health-data purge** (issue #212, G1.3, [`src/consent/health-purge.ts`](src/consent/health-purge.ts)): once a
  user's `health_data` consent has been withdrawn for 30 days without a new grant, the worker (every 15 s, with the
  account jobs) writes a `health_data_purge` event with the cutoff to the privacy log under the consent endpoint's
  lock, and calls `app.purge_health_data(cutoff)` in the same transaction, which deletes the user's health data
  created before the cutoff (activities, imports, VO2max, body metrics, diary and water entries, workouts, active
  energy, medication, the nutrition goal, thresholds, food recognitions, overall analyses, Hevy workout links, a height
  written before the cutoff, and the derived load series) and expires every sync cursor of the user (feed lock first;
  nothing changes on a repeat), and after the commit removes their
  objects last written before the cutoff in `activity-streams`, `activity-files` and `meal-photos`. A failed object
  removal stays pending in `app.health_data_purges` and is retried. Account, settings, consents, devices, custom
  foods, routines and exercises stay. If the event can't be written, nothing is purged.
- **Privacy-log replay** ([`src/privacy-replay.ts`](src/privacy-replay.ts), [`src/privacy-log/replay.ts`](src/privacy-log/replay.ts)):
  after any restore of the database or Storage, run `node dist/privacy-replay.js` (same image) **with the API and the
  worker stopped** and before they start. It first reconciles deletions and revoked sessions recorded at Auth (ADR-0010:
  the record a database restore can't roll back), then applies the **entire** log, idempotently: every deleted
  account gets its marker and is purged again (also if the restored marker says complete, since Storage may be
  older); with no worker running, restored `active` jobs of those users are stale and are deleted too. Each user's
  consent per purpose is set to its latest event, a withdrawal at its logged time (an Auth user without a profile gets
  one; users the restored Auth doesn't have are skipped; a restored grant from before a logged withdrawal that a later
  grant ended is withdrawn at that time), and each user's latest health-data purge is applied with its logged cutoff
  (`app.replay_health_data_purge`: the event is the proof, the restored consents aren't consulted), Storage checked
  separately. Needs `API_DATABASE_URL` (API
  login), `WORKER_DATABASE_URL` (worker login), `SUPABASE_URL`, `SUPABASE_SECRET_KEY` and the Apple variables (revocation). It logs counts only. Exit code 0: all
  applied, the API and the worker may start. 1: it failed (Auth or Storage down, …); fix the
  cause and run it again, it resumes. 2: deletions are still pending; keep the system in maintenance mode, make sure
  no worker runs, and run it again.
- **Sign in with Apple** (0.14, [`src/apple`](src/apple)): before deleting the rows, the purge revokes every stored
  Apple refresh token with Apple (`/auth/revoke`, TN3194) under the client ID it was issued to. A failed revocation
  keeps the deletion pending and the token stored, and retries; so do a missing Apple configuration and a token that
  doesn't decrypt with `APPLE_TOKEN_ENCRYPTION_KEY` (a wrong key never costs the token). A failing purge is backed
  off per user (1 min, doubling up to 1 h), so it never holds up the deletions behind it.
- **Data export** (0.13c, [`src/data-export`](src/data-export)): in the same 15 s run the worker builds each
  pending `app.data_exports` row into a ZIP (`manifest.json`, `data/<table>.json` with the user's rows of every table
  in [`inventory.ts`](src/data-export/inventory.ts), `files/<bucket>/<path>` with the user's objects of every bucket
  but `exports`), uploads it to `exports/<user_id>/<id>.zip` and marks it `ready` for 24 h, or `failed`. Expired
  ZIPs are deleted and their rows marked `expired`. A failed build may still have left its upload in Storage, so a
  failed row gets `expires_at = now()` and the same scan deletes its object (retried until it succeeds).
  As a backstop, every run also sweeps `exports`: an object older than 1 h that belongs to no ready, unexpired export
  (e.g. an upload that committed after its build was given up) is deleted. Same credentials as account deletion.
  Logs carry counts only.
  The API side ([`data-export.controller.ts`](src/data-export/data-export.controller.ts)): `POST /v1/me/export`
  requests one (while one is pending it returns that one instead: one running export per user), `GET /v1/me/export`
  returns the latest one's status, and `GET /v1/me/export/download` streams the ready ZIP until it expires, with
  the bearer token like any other call, never as a Supabase signed URL (02-architecture → Authorisation).
- **User jobs** carry their user in `data.userId` (the purge deletes them by it) and do their work in
  `withActiveUser`, which skips it once the account is gone or its deletion is requested. **Every job that
  processes health data** uses `withHealthDataConsent` instead ([`src/consent/consent.ts`](src/consent/consent.ts)),
  which also skips it without an active `health_data` consent, so a job queued before a withdrawal does nothing.

## Behaviour

- **Routes** live under `/v1` through Nest's URI versioning (`defaultVersion: '1'`), not a global prefix, so
  Nest's 404 handling also covers paths outside `/v1`.
- **Health:** `GET /v1/health` is liveness and never touches the database. `GET /v1/health/ready` asks the
  database for `current_user` and answers `503` `database_unavailable` within 2 s unless it answers as
  `enduva_api_login`. The probe behind it always ends and gives its connection back: the checkout is bounded by
  `DATABASE_CONNECT_TIMEOUT_MS`, the query by a 2 s `query_timeout` after which its client is destroyed, and
  concurrent readiness requests share one probe. `GET /v1/health/migrations` (public, `no-store`, not in the
  OpenAPI document) lists the applied migrations from the ledger, `{"applied":[{"version","name","sha256"}]}`, read
  as `enduva_api` in a read-only transaction; the deploy pipeline takes its baseline from it (ADR-0010 → Migrations
  and tooling). The files are public in this repository, so it reveals nothing new.
- **Errors:** every error is RFC 9457 problem details (`application/problem+json`) with `type: about:blank`, the
  status phrase as `title`, `status` and a stable `code` from [`src/problem/problem.ts`](src/problem/problem.ts).
  Throw `ProblemException(code)` for expected errors. Messages of Nest and Express exceptions are not passed on.
  Unexpected errors become `500` `internal_error` and are logged with the request ID and their category only: the
  `err` serializer ([`src/logging/safe-error.ts`](src/logging/safe-error.ts)) never logs messages, causes, stacks
  or other properties, since those can carry request input. The category comes from an allowlist of known error
  classes checked with `instanceof` (e.g. `DatabaseError`, `HttpException`, `TypeError`, then `Error`), never from
  the thrown value's `constructor` or `name`; anything else is `Unknown`. Neither the serializer nor the filter
  throws, whatever is thrown.
- **Logging:** pino JSON on stdout. The request logger is the first middleware, ahead of the body parser, so every
  request gets a server-generated ID, echoed in the `x-request-id` response header. An incoming `x-request-id` is
  ignored: it is client-controlled. Request logs hold only ID, method, the matched route template (e.g.
  `/v1/items/:id`; `(unmatched)` when the request ended before routing), status and duration: no raw paths or query
  strings, headers, tokens, bodies, client IPs or health data. Nest's own logs go through the same logger
  (nestjs-pino).
  Database errors add only their SQLSTATE (in full if known, otherwise only its class) and their table and constraint, only if the schema declares
  that name ([`src/db/errors.ts`](src/db/errors.ts); new tables go into its `schemaTables` list): never the query text, parameters, Drizzle's message or stack, or
  Postgres' message, detail, hint or where. This holds for every database log path (request errors, readiness,
  idle client errors).
- **Authentication:** a global guard ([`src/auth`](src/auth)) requires `Authorization: Bearer <access token>` on every
  route not marked `@Public()` (only health and `POST /v1/contact` are). The token must verify against Supabase's JWKS with exactly
  `AUTH_JWT_ALGORITHM`, carry the exact `AUTH_ISSUER` as `iss`, `aud` and `role` `authenticated`, a valid `exp` and an
  `iat` not in the future (10 s clock skew), a UUID `sub` and `session_id`, and not be an anonymous user's. The JWKS
  is cached for 10 minutes and refetched when a token names an unknown key ID (rotation); every fetch attempt, a
  failed one too, starts a 30 s cooldown ([`src/auth/jwks.ts`](src/auth/jwks.ts)).
  Every rejection is the same `401 unauthorized` with `WWW-Authenticate: Bearer`; the reason is neither sent nor
  logged, and neither are tokens or claims. If the JWKS can't be fetched, requests fail closed with `503`
  `auth_unavailable`. The request keeps only `sub`, `role` and `session_id` as its claims. The throttler runs before
  the guard, so unauthenticated requests are limited too.
- **Throttling:** `@nestjs/throttler` as a global guard, in memory per process. Each matched endpoint (controller and
  handler) has its own bucket per client IP, so the limit is not an API-wide or ingress-wide request limit. The
  guard runs after the body parser and routing: requests to unmatched routes and requests whose body is rejected are
  never counted. Over the limit: `429` `rate_limited` with `Retry-After`. Per-user limits are not in place yet; an
  overall request limit belongs to the ingress.
- **Client IPs:** the throttler keys on Express' `req.ip`, which takes `X-Forwarded-For` only from a peer in
  `TRUST_PROXY`. Every peer listed there can choose the client IP it forwards, so list only the ingress. In Dokploy,
  every deployed service joins the shared `dokploy-network` by default, and so can reach every other one
  ([Dokploy networks](https://docs.dokploy.com/docs/core/networks)): trusting that network's subnet, or a named range
  such as `uniquelocal` that covers Docker's subnets, lets any service on the server spoof client IPs. Trust
  Traefik's address(es) on the network it shares with the API, pinned so a recreated container keeps them, or a
  dedicated subnet that only Traefik is attached to besides the API. The production value is set with the deploy
  (0.12c).
  The web server's SSR calls (public share page) come from the web container, so it forwards the visitor's IP in
  `x-enduva-client-ip` with `x-enduva-internal-secret`; the throttler uses that IP only when the secret matches
  `INTERNAL_CLIENT_IP_SECRET` ([`src/client-ip.ts`](src/client-ip.ts)).
- **Database:** one pg pool on `DATABASE_URL` ([ADR-0002](../../docs/adr/0002-db-access-and-rls.md)). It connects
  lazily, so the API starts and stays live while the database is down. A request whose `claims` were set by the
  auth guard runs its handler in **one** `withUserTx` transaction as `enduva_api`, with the claims set
  transaction-locally. The transaction commits before the response is sent
  and rolls back if the handler throws. Handlers take it with the `@RequestTx()` parameter decorator and pass it to
  services; using it on a route without verified claims fails with a `500`. Requests without claims get no
  transaction.
- **Session and account check** ([ADR-0010](../../docs/adr/0010-self-hosted-postgres.md) → Session check): the first
  statement of every request transaction, so a request started after a revocation by our API committed is refused
  ([`src/auth/account-status.ts`](src/auth/account-status.ts)). Our own tables decide first, uncached: a revoked
  device for the session, or an account whose deletion was requested (also after the purge removed its devices),
  answers `401 device_revoked`, on which clients wipe their local account data; a session our API ended
  (`app.ended_sessions`), a suspended account or a token issued before the restore cutoff answers `401 unauthorized`.
  Then Supabase Auth's verdict on the session (`GET /auth/v1/user` with the request's token, fetched by the guard before
  the transaction, [`src/auth/session-check.ts`](src/auth/session-check.ts)): cached 30 s per session; a session or
  user gone or banned at Auth answers `401 unauthorized`; while Auth is unavailable a positive up to 5 minutes old is
  used, else `503 auth_unavailable`. A user's first request creates their profile and settings with defaults.
  Clients sign out through `POST /v1/me/sign-out` (or the iPhone's `revoke-all`) before their Auth logout, so the
  session is refused at once; only a sign-out made directly at Auth waits for the cache (up to 30 s).
- **Revocations at Auth** ([`src/auth/revocation-mirror.ts`](src/auth/revocation-mirror.ts)): revoking devices and
  `revoke-all` record the ended session IDs in the user's Auth `app_metadata` (`enduva_ended_sessions`) before they
  commit, and `DELETE /v1/me` bans the user and marks the deletion there (`enduva_deletion_requested_at`), so a restore
  of the database can't bring them back. Every writer holds the account lock and reads the user afresh first. A Watch's
  refresh token is stored encrypted (`app.device_session_secrets`, `APPLE_TOKEN_ENCRYPTION_KEY`); once the Watch is
  revoked the worker refreshes its session and logs it out at Auth, then drops the mirror entry
  ([`src/devices/session-end.ts`](src/devices/session-end.ts)).
- **Auth reconciliation** ([`src/account-deletion/auth-reconcile.ts`](src/account-deletion/auth-reconcile.ts)): the
  worker, at start and hourly, records the deletion of users marked at Auth and of active accounts whose Auth user is
  gone (confirmed per ID with `user_not_found`), and re-applies mirrored session revocations. If more than 5 accounts
  and more than 10 % of them look gone, it records none and logs an error; confirm with
  `node dist/account-admin.js reconcile --confirm-count <n>`.
- **Operator actions** ([`src/account-admin.ts`](src/account-admin.ts)): `node dist/account-admin.js delete <user-id>`
  or `suspend <user-id>` (same image and environment as the worker) instead of the Supabase dashboard: delete marks the
  user at Auth and records the deletion like `DELETE /v1/me`; suspend bans the user at Auth and records
  `app.account_suspensions`. Exit code 0: done; 1: failed, run it again; 2: usage.
- **`/v1/me`:** `GET` returns the user's profile with a strong `ETag` bound to the user and version
  (`"<version>-<digest>"`, the digest an opaque hash of both), so two accounts at the same version never share a tag:
  a tag left over from an account switch gets neither a `304` nor a write. `PATCH` updates the user-editable fields
  (JSON merge semantics: a missing field stays, `null` clears it), validated by the contract's `MeUpdate` schema
  ([`packages/contracts/src/me.ts`](../../packages/contracts/src/me.ts)). Unknown
  fields, `role` among them, are refused; names may not contain control characters; time zones must have the IANA
  area form (`Area/Location`, any case) or be `UTC`, and are stored as ICU's canonical ID for them (`Europe/berlin` →
  `Europe/Berlin`, `Asia/Kolkata` → `Asia/Calcutta`); links outside the areas (`US/Eastern`) and ICU-only IDs
  (`SystemV/EST5`, `PST`) are refused. `onboardingCompleted: true` stamps the time
  once. `PATCH` requires `If-Match` with **exactly one strong tag, the current one**: missing →
  `428 precondition_required`; outdated, another account's, weak (`W/"…"`), `*` or a list of tags →
  `412 precondition_failed`. HTTP allows `*` and lists, but this endpoint deliberately takes only the single form.
  An invalid body is a bare `400 bad_request` that echoes no input. Both use `Cache-Control: no-store`. Setting body
  data (`heightCm`) needs an active `health_data` consent (`403 consent_required`); clearing it doesn't.
  `preferences` replaces the account's ISO weekday (1–7), weight units and water target (0–10,000 ml, zero disables it).
  `appleStatus` is absent until an iPhone reports its HealthKit request and WorkoutKit toggle. These fields live in
  `user_settings` and advance the profile version in the same transaction. Encoders that omit nil values can send
  `clearFields` for display name, birth date, sex and height. Sending a value and clearing it together is invalid.
- **Admin area** (5.3, [`src/admin`](src/admin), [ADR-0012](../../docs/adr/0012-admin-area-and-ai-kill-switch.md)):
  `/v1/admin/…` lists users (no health data, no email; search by ID prefix or exact email via Auth), sets a user's
  daily AI quota and manual entitlement, switches feature flags (`ai_kill_switch`: every AI call refused at the egress
  gate, requests answer `ai_unavailable`) and reads the audit log. `403 forbidden` unless the profile's `role` is
  `admin`, which only an operator sets; the database's admin functions check it again and write the audit entries.
- **Consents** (0.13a, [`src/consent`](src/consent)): `GET /v1/me/consents` lists the state of each purpose
  (`health_data`, `ai_nutrition`, `ai_coach`); `PUT /v1/me/consents/{purpose}` grants (`granted: true` with the
  current text version from `consentVersions` in the contracts, else `409 consent_version_outdated`) or withdraws
  (`granted: false`), each with its `source` (`web`/`ios`). Each grant is a row with version, time and source; a
  withdrawal stamps `revoked_at` and `revoked_source`, so the rows are the consent history. **Every endpoint that
  ingests or processes health data** (sync pushes, file uploads, …) calls `assertHealthDataConsent(tx)` first.
  The guard and the worker check lock the active consent row until their transaction ends, so a withdrawal waits
  for running ingestion and jobs. AI consent is enforced before AI egress (1.8). The rows go with the account
  (cascade from `profiles` in the purge).
- **Sign in with Apple** (0.14, [`src/apple`](src/apple)): account deletion must revoke the Apple authorization
  with the client ID the user signed in with (App Review 5.1.1(v), TN3194), so the API keeps one Apple refresh token
  per client ID in `app.apple_tokens`, AES-256-GCM encrypted (`APPLE_TOKEN_ENCRYPTION_KEY`, bound to user and client
  ID). `POST /v1/me/apple/tokens` takes `{client: "ios", authorizationCode}` (native sign-in, re-auth before
  deletion), `{client: "web", authorizationCode}` (web re-auth, redeemed with `APPLE_WEB_REDIRECT_URI`) or
  `{client: "web", refreshToken}` (the provider refresh token of a web OAuth sign-in, sent by the web server). It
  redeems or checks it with Apple, refuses a token of another Apple ID than the account's (`409
  apple_account_mismatch`; the account's Apple `sub` comes from `app.apple_subject()`), and upserts it. `GET
  /v1/me/apple` says whether the account has an Apple identity (`linked`) and a stored token (`revocable`): linked but
  not revocable means re-authenticate with Apple before `DELETE /v1/me`. Every call to Apple carries a client secret
  made on the spot: an ES256 JWT signed with the `.p8`, valid for five minutes, so the API stores no secret that
  expires. The endpoint holds no database connection while Apple answers (`OwnTransactions`): a short transaction
  reads the Apple subject, Apple is called, and a second one locks the profile row, runs the account check and stores
  the token. The purge locks the same row before it reads the tokens to revoke, so a capture racing a deletion is
  either revoked or refused (`401 device_revoked`). The data export lists the rows without the ciphertext.
- **Hevy sync** (#293, [`src/hevy`](src/hevy)): the user connects Hevy with their personal Hevy API key (a Hevy Pro
  feature) through `PUT /v1/integrations/hevy`. The API checks it with Hevy (`GET /v1/user/info`; `400
  hevy_key_invalid` if refused, `503 hevy_unavailable` if Hevy is down, limits us or the sync is off), holding no
  database connection meanwhile, stores it AES-256-GCM encrypted in `app.hevy_connections` (`HEVY_KEY_ENCRYPTION_KEY`,
  bound to the user) and queues a `hevy-sync` job through `app.queue_hevy_sync()` (one waiting job per connection
  generation). It also returns a new webhook token, shown only then. Hevy has no API for webhook subscriptions, so the user enters
  `webhookUrl` and `webhookAuthorization` in Hevy's developer settings (API key & webhooks); only the token's SHA-256
  is stored. `GET` shows the state (`consentRequired`: connected, but nothing syncs without the `health_data`
  consent); `DELETE` deletes the key and token, so the webhook is refused and Hevy drops it after its retries. The key
  never leaves the server: not in a response, the export (which omits it and the hash) or a log (requests log no body
  or headers; Hevy errors carry the status only). Account deletion takes the row with the profile cascade.
- **Hevy import** (#293, [`src/hevy/sync.ts`](src/hevy/sync.ts)): the worker's `hevy-sync` job (only with
  `HEVY_KEY_ENCRYPTION_KEY` set) runs under the `health_data` consent; without it the job does nothing and the
  connection waits. The first run pages through all workouts (`GET /v1/workouts`); later runs apply Hevy's workout
  events since the last run (`GET /v1/workouts/events`), oldest first, so updates and deletes follow. Each Hevy workout
  becomes a `source: 'hevy'` workout with its exercises and sets ([`mapping.ts`](src/hevy/mapping.ts): set types,
  supersets, RPE, notes; values outside Enduva's checks are dropped), deduplicated through `app.hevy_workouts` (Hevy
  id → workout, skipped while Hevy's `updated_at` is unchanged); an update replaces the exercises and sets, a workout
  the user deleted in Enduva stays deleted. Exercises map by template through `app.hevy_exercises`: first a reviewed
  title table, then the library by name (`Name (Equipment)` as `Equipment Name`), else a custom exercise from the
  Hevy template, named in the user's locale. Every written workout requests its training-load recompute. Errors land in
  `sync_error` (`invalid_key` stops at once; `unavailable` is retried 3 times with backoff).
- **Hevy webhook and poll** (#293): Hevy calls `POST /v1/integrations/hevy/webhook/{webhookId}` (public, 600 calls a
  minute per IP, body up to 1 KiB) when the user logs a workout. Acting for no user, the API queues the sync of the
  connection with that webhook id and the presented token's SHA-256 in one statement (`app.queue_hevy_webhook_sync`),
  answering `200` at once; the body is ignored, the job fetches what changed. The job carries the token hash so the
  worker can skip it if the connection has been replaced. An unknown webhook or a wrong token is `401`, and Hevy
  removes a webhook after its retries fail. The webhook reports new workouts only, so the worker also queues due syncs
  every hour (never synced, or not for 6 hours; with the `health_data` consent; not after `invalid_key`).
  `app.queue_due_hevy_syncs` skips accounts being deleted. Changes and deletes made in Hevy arrive within about 7 hours.
- **Hevy routine import** (#487, [`src/hevy/routines.ts`](src/hevy/routines.ts)): on the user's request,
  `POST /v1/integrations/hevy/routines/import` reads every routine (`GET /v1/routines`, every page) and the templates
  of exercises that map to nothing yet with the stored key, holding no database connection, then writes them in one
  transaction that locks the connection row and asks Hevy nothing (a disconnect or new key meanwhile is `409
  hevy_not_connected`). Routines are training plans, so no consent is needed.
  Each Hevy routine maps through `app.hevy_routines` (Hevy id → routine, Hevy's `updated_at`, and the routine version
  the import wrote): unchanged in Hevy is left as is, a routine edited (version moved on) or deleted in Enduva is
  skipped and reported, otherwise it is created or its name, notes and exercises replaced (folder and order stay).
  Exercises map like the workout import's. What routines can't hold (steps/floors, the Hevy folder, more than 50
  exercises or sets, rests over an hour) is dropped and named in the answer.

## Error tracking

With `GLITCHTIP_DSN` set, API and worker report unexpected errors to GlitchTip through the Sentry Node SDK
([`src/error-tracking.ts`](src/error-tracking.ts)): the API every error that becomes a 500 (`ProblemFilter`), with
our internal user ID, the route pattern and the request ID; the worker database and pg-boss errors; both uncaught
exceptions and unhandled rejections. Without a DSN the SDK is never started, so local development and CI send nothing.

Every event passes the shared privacy scrubber [`@enduva/error-tracking`](../../packages/error-tracking): no
bodies, cookies, headers, query strings, local variables or IPs, only a pseudonymous user ID, and **no free text**:
exception messages (causes included) are replaced, since a message can carry request values, e.g. a
`DrizzleQueryError` with its bound parameters. The exception type, stack, route and request ID remain; the request
ID leads to the log lines. There is no tracing. Server setup and the test exception:
[GlitchTip runbook](../../docs/runbooks/glitchtip.md).

## OpenAPI

[`openapi.json`](openapi.json) is the OpenAPI 3.1 spec of this API, generated from the Zod schemas in
[`@enduva/contracts`](../../packages/contracts) (`zod-openapi`, no Nest decorators or compiler plugin; ADR-0001) and
committed. `pnpm generate` (Turbo runs it before build, typecheck, lint and test) rewrites it; CI fails when the
committed file differs from a fresh run. Never edit it by hand: change the contract, regenerate, commit both. The
handlers use the same schemas: request bodies are parsed with them, and response types are the contracts' types.

## Tests

- **`DELETE /v1/me`** deletes the account: it needs the body `{"confirmation": "DELETE"}` (else `400 bad_request`)
  and answers `202` without a body. The account is refused from then on and purged in the background (see Worker →
  Account deletion).
- Unit tests for the env schema, the problem mapping, error categories and query-error redaction (including hostile
  thrown values: shadowed or throwing `constructor`, proxies, primitives) and the transaction interceptor.
- `test/health.e2e.test.ts` boots the real `AppModule` under SWC: DI through decorator metadata, liveness,
  readiness without a database, request IDs, problem bodies (404 inside and outside `/v1`, malformed body,
  unexpected and hostile errors), log redaction and throttling.
- `test/dist.e2e.test.ts` runs the SWC build with plain `node`: it boots, serves `/v1/health`, and refuses to boot
  with an invalid environment. The worker entrypoint refuses any login but `enduva_worker_login`.
- `test/database.e2e.test.ts` runs against the **local** stack (the application database as the API login), with access
  tokens from real sign-ins through the local Auth server: readiness, a request transaction as `enduva_api` under
  RLS, rollback, and a failed query whose parameter stays out of the logs.
  Without a running stack its tests are reported as skipped (`SKIPPED, not running` in the suite name), as in CI.
- `test/token-verifier.test.ts` checks token verification with locally generated keys: wrong `iss`/`aud`/`role`,
  HS256 (also with the public key as secret), `none`, the other asymmetric algorithm, unknown or forged keys,
  tampering, expiry and `iat`/`nbf` around the clock skew, missing claims, anonymous users; and the remote JWKS
  (caching, rotation with concurrent tokens sharing one refetch, fail closed, at most one fetch per 30 s cooldown also
  while fetches fail, 503 for unknown keys until a fetch succeeds, no redirects) against a stand-in endpoint.
  `test/auth-guard.e2e.test.ts` runs the guard on the real `AppModule` against that endpoint: protected and public
  routes, malformed and duplicate headers, `503`, throttling first, no token in the logs.
- `test/auth.e2e.test.ts` signs in through the **local** Auth server and covers `/v1/me`, profile creation, a
  foreign issuer, and the unexpired tokens of signed-out, deleted, soft-deleted and banned accounts (reads and
  writes) and of a revoked device right after a successful request. Skipped without a running stack, like the
  database tests. `test/me.e2e.test.ts` covers `PATCH /v1/me` there (ETags, 428/412 without writing, another account's tag in a
  conditional GET and `If-Match`, invalid bodies; each test with its own users) and checks the bodies against the
  contract's `Me` and `Problem` schemas. The body schema's own tests are in `@enduva/contracts`.
  `test/account-deletion.e2e.test.ts` deletes an account through `DELETE /v1/me` and the worker's purge and checks
  that nothing of it remains (every `app` table with a `user_id`, found from the catalog, the Auth user and sessions,
  its queued and finished jobs), that its token still gets `device_revoked` after the purge, that another account is
  untouched, that a 404 other than `user_not_found` keeps the purge pending, and that a first request still open
  across the deletion leaves no profile behind. `test/health-purge.e2e.test.ts` covers the health-data purge: only
  after 30 days withdrawn, logged first, nothing after a new grant or without the log, and a restore whose purge event
  predates the backup replayed back to the purged state (a second replay leaves the feed, the purge record, a rebuilt
  load series and the consents unchanged), a logged purge after a re-grant from a backup taken while the original
  grant was active, and what a later grant added (a height entered after the cutoff included) kept.
