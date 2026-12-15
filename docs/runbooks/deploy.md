# Production deploy

Roadmap 0.12c, single-environment phase (T25). Every push to `main` runs one pipeline
([`images.yml`](../../.github/workflows/images.yml)), one push at a time (`main-pipeline`):

1. **publish**: builds the four images and pushes them to GHCR (private). Each digest is handed on as an artifact.
2. **baseline**: the migration history production has applied, from the public `GET /v1/health/migrations`
   (versions and SHA-256 of the applied files). While [`deploy/cutover.json`](../../deploy/cutover.json) exists, the
   empty history instead (the first deployment on the one database, [cutover.md](cutover.md)).
3. **verify (isolated candidate)**: a fresh database in CI replays exactly that history; the candidate's own
   `db-migrate` applies the remaining migrations under the gate the deploy renders; the seeds, the database's
   integration suites (roles, RLS, cross-tenant) and one backup with the production script run. Then the pushed images
   run **by digest** and the smoke tests pass, including the worker's queue round trip. Only then does it write the
   production receipt ([`verify-candidate.sh`](../../deploy/scripts/verify-candidate.sh)).
4. **deploy (production)** ([`deploy-production.yml`](../../.github/workflows/deploy-production.yml)), under the
   `deploy-production` lock:
   1. checks the sign-up lock and the Storage buckets;
   2. checks the receipt;
   3. deploys the **same digests** to Dokploy, with the receipt's baseline and migration set as `db-migrate`'s gate.
      In the stack, `db-migrate` migrates (only if the database's history starts with that baseline) before the API
      and the worker start;
   4. runs the smoke tests against the public hosts.

Agents never deploy, migrate or call Dokploy or Supabase by hand. Production changes only through this pipeline.

## What refuses a production write

- No receipt (the verifier failed or didn't run): the deploy job doesn't start.
- A receipt for another SHA, other digests or another migration set, or with a baseline that isn't the start of the
  migration set ([`receipt-gate.mjs`](../../tools/receipt-gate.mjs)): the job stops before anything changes.
- Sign-up is not locked on production, or a Storage bucket differs from
  [`tools/storage-buckets.mjs`](../../tools/storage-buckets.mjs): the job stops before any write.
- Production has applied a migration the candidate doesn't contain, or an applied file was changed: the verifier
  refuses.
- The production database's history doesn't start with the receipt's baseline (it moved on, or it isn't the database
  the receipt was verified against): `db-migrate` exits before bootstrap or any write, the API and the worker don't
  start, and the deploy fails. The old containers stopped by the deploy stay stopped: re-verify (below).
- The run's SHA is no longer the head of `main` (e.g. a re-run of an older run): the deploy job writes nothing and
  leaves production to the newer run, so a re-run can't roll production back.
- A migration file already on `main` was changed, renamed or deleted: CI fails (`supabase-bootstrap`). Applied
  migrations are immutable, because the verifier replays production's history from the files in the checkout. The only
  exception is a file that failed in production and is listed in `db/migrations/replaced.txt` by the same PR (below).

**Re-runs:** a deploy that failed in the middle of its migrations is re-run as is (**Re-run failed jobs**):
`db-migrate` accepts a history that is the receipt's baseline followed by some of the candidate's files, and continues
after the last one applied. If production's history moved on otherwise, use **Re-run all jobs** (or push again): the
verifier checks the same SHA against the new history and writes a fresh receipt.

### A migration fails in production

`db-migrate` runs each file in one transaction, so a failing file leaves nothing behind: the database is at the
receipt's baseline plus the files before it, the new API and worker don't start, and the old ones were already stopped.
Its log names the file and the error. Production stays down until one of these is merged:

- **Restore service first** (the data needs a repair before the file can work): a PR that reverts the PR with the
  failing file and adds the file's name as a new line to
  [`db/migrations/replaced.txt`](../../db/migrations/replaced.txt) (`<file>.sql failed in production (#issue)`), so
  the immutability check lets it go. The previous application version deploys on the unchanged schema. Repair the data
  (a normal migration or the app), then bring the change back under a new timestamp.
- **Fix forward:** a PR that corrects the failing file in place and lists it in `replaced.txt` the same way.

The file must never have committed in production; `replaced.txt` is only for that case. If production applied it
after all, `db-migrate` refuses the changed checksum and nothing is written. Either PR needs the baseline by hand
(below), since the API is down. Developers whose local database applied the old version run `db:reset`.

### Baseline by hand

If the API is down (for example a migration failed and a fixed file follows), the `baseline` job can't read the
history. Every `db-migrate` run logs the history it found as a line `ledger [{"version":…,"sha256":…},…]` (Dokploy →
the compose → Logs → `db-migrate`). Copy that JSON array and run the pipeline by hand for the head of `main`: Actions
→ `images` → **Run workflow** on `main` with `baseline` set to it. The verifier checks the candidate against exactly
that history, and `db-migrate` refuses it anyway if it doesn't match the database.

## Owner setup (once)

### GitHub: environment `production`

Settings → Environments → **New environment** `production`. Under deployment branches, choose **Selected
branches** and add `main` only. No required reviewers until G1.6.

| Kind | Name | Value |
| --- | --- | --- |
| Secret | `SUPABASE_SECRET_KEY` | A production secret key (`sb_secret_…`, Dashboard → API Keys → Secret keys), only for reading the Storage buckets in the deploy job's check. Create a dedicated one for the pipeline |
| Secret | `DOKPLOY_API_KEY` | Dokploy → Profile → API/CLI → generate a key for this pipeline |
| Variable | `DOKPLOY_URL` | Base URL of the Dokploy panel, e.g. `https://<dokploy host>`, without a trailing slash |
| Variable | `DOKPLOY_COMPOSE_ID` | ID of the compose service below (in its URL in Dokploy), e.g. `B85DKIGp7aceL4uwfN9Gi` |
| Variable | `SUPABASE_PROJECT_REF` | Production project ref |
| Variable | `SUPABASE_PUBLISHABLE_KEY` | Production publishable key (public, used for the sign-up lock check) |

### Dokploy: registry

The images are private. Dokploy pulls them with a registry entry (Settings → Registry), which already exists:

- **Registry URL: `ghcr.io`**. Leave it empty and Dokploy logs in to Docker Hub instead, so every pull fails.
- Username `soeenplop`. The password is a **classic** personal access token with **`read:packages` only**.
- **Renewal:** before the token expires, create a new one with the same scope, put it in the registry entry, use
  **Test** there, then delete the old token on GitHub. When it expires, the next deploy fails while pulling the
  images. Production keeps running the old containers.

### Dokploy: compose service

The lead created it through the Dokploy API: project `enduva`, compose `production` (ID `B85DKIGp7aceL4uwfN9Gi`),
its environment and its domains, with DNS already resolving. To set it up from scratch:

1. Project `enduva` → **Create service → Compose**, name `production`, type **Docker Compose**, source
   **Raw**. Leave the file empty: the pipeline writes it on every deploy (rendered from
   [`deploy/compose.production.yaml`](../../deploy/compose.production.yaml) with the image digests). Never edit it
   in Dokploy, and leave autodeploy off. Dokploy doesn't build anything.
2. **Environment** tab (values never go into the repo):

   | Variable | Value |
   | --- | --- |
   | `POSTGRES_PASSWORD` | The stack's Postgres superuser `postgres`, used only by `db-migrate`. Postgres sets it when its volume is new and keeps it; changing it later needs `ALTER ROLE postgres` in the container too |
   | `DB_MIGRATOR_PASSWORD`, `DB_API_PASSWORD`, `DB_WORKER_PASSWORD`, `DB_BACKUP_PASSWORD`, `FOOD_CATALOG_APP_PASSWORD` | The logins `enduva_migrator`, `enduva_api_login`, `enduva_worker_login`, `enduva_backup` and `food_catalog_app` ([`db/bootstrap.sql`](../../db/bootstrap.sql)). `db-migrate` sets each one on every deploy, so rotating one is a redeploy |
   | `AUTH_USERS_CREATED_AFTER` | Optional. An ISO timestamp; the API refuses users Auth created at or before it (the cutover's guard, [cutover.md](cutover.md)). Empty or unset: no guard |
   | `POSTGRES_HOST_PORT` | Optional, default `5433`. The host's loopback port of the database, for the catalog sync's cron job and restores ([database.md](database.md)) |
   | `AUTH_ISSUER` | `https://<project-ref>.supabase.co/auth/v1` |
   | `SUPABASE_URL` | `https://<project-ref>.supabase.co` |
   | `SUPABASE_PUBLISHABLE_KEY` | Production publishable key |
   | `SUPABASE_SECRET_KEY` | Production secret key (`sb_secret_…`), server side only: the worker (account deletion, data export) and the API (streaming data exports). Create a dedicated one in the dashboard (API Keys → Secret keys) |
   | `TRUST_PROXY` | **Required:** Traefik's exact address on `dokploy-network` (see below). Without it, Express sees Traefik's IP for every visitor and public rate limits like `POST /v1/contact` (5 / 10 min) collapse into one shared bucket |
   | `INTERNAL_CLIENT_IP_SECRET` | **Required:** 32+ random characters (`openssl rand -hex 32`), API and web. The web server's SSR calls to the API (public share page `/s/<token>`) forward the visitor's IP with it; the API honours that IP only with this secret. Without it every share visitor lands in the web container's throttle bucket. The web server trusts the forwarded chain because only Traefik and our own containers reach it on the Dokploy network (an accepted residual risk: such a peer is already trusted infrastructure). Rotating it is a redeploy |
   | `APPLE_SIGNIN_TEAM_ID`, `APPLE_SIGNIN_KEY_ID` | Apple Team ID (`4K9Y59Z87Y`) and the Key ID of the "Enduva Sign in with Apple" key. API and worker |
   | `APPLE_SIGNIN_P8` | That key's `.p8` PEM, **base64-encoded** (`base64 -i AuthKey_<key id>.p8`). API (redeems Apple codes) and worker (revokes Apple tokens on account deletion). The owner owns the key |
   | `APPLE_TOKEN_ENCRYPTION_KEY` | 32 random bytes, base64 (`openssl rand -base64 32`): encrypts the stored Apple refresh tokens. API and worker. Losing it only means stored tokens can't be revoked any more (users re-authenticate on deletion); never rotate it without re-encrypting |
   | `HEVY_KEY_ENCRYPTION_KEY` | Optional. 32 random bytes, base64 (`openssl rand -base64 32`): encrypts the users' stored Hevy API keys (Hevy sync, #293). API and worker. Empty turns the Hevy sync off (connecting answers `503 hevy_unavailable`). Losing it means every user has to reconnect Hevy; never rotate it without re-encrypting |
   | `TURNSTILE_SECRET` | Secret of the production Cloudflare Turnstile widget (`0x4AAAAAAGXBOONCBWDjvHnR`, the same one Supabase Auth uses). API only (`POST /v1/contact`). The widget in Cloudflare must list both `app.enduva.de` and `enduva.de` |
   | `RESEND_API_KEY` | Sending-only Resend API key (the same one Supabase Auth and GlitchTip send with). API only (`POST /v1/contact`) |
   | `OPENAI_API_KEY` | OpenAI API key of the Enduva project (T17). API and worker. Never logged |
   | `AI_MODEL_FAST`, `AI_MODEL_SMART`, `AI_MODEL_VISION` | OpenAI model ID of each role, currently `gpt-6.1-terra` for all three (owner decision, 2026-12-07). API and worker; set together with the key |
   | `API_GLITCHTIP_DSN`, `WORKER_GLITCHTIP_DSN`, `WEB_GLITCHTIP_DSN` | DSNs of the GlitchTip `api`, `worker` and `web` projects, or empty (error tracking off) |

   Fixed in `deploy/compose.production.yaml`, not in Dokploy: `ENDUVA_WEB_ORIGIN=https://app.enduva.de` and the
   production Turnstile site key `ENDUVA_TURNSTILE_SITE_KEY=0x4AAAAAAGXBOONCBWDjvHnR` (public; its secret is set in
   Supabase Auth by the bootstrap and in Dokploy as `TURNSTILE_SECRET` for the contact form).

   Every database password: 32+ random characters without URL-reserved ones (`openssl rand -hex 32`), each a
   different one. They are part of connection URLs in the compose file.
3. **Domains**, HTTPS on, certificate **Let's Encrypt**. The Domains tab offers only the services of the saved
   compose file, which is empty until the first deploy. So either create the domains through the Dokploy API
   (`domain.create` for the compose), as the lead did, or add them in the tab after the first deploy:

   | Service | Host | Port |
   | --- | --- | --- |
   | `api` | `api.enduva.de` | 3000 |
   | `web` | `app.enduva.de` | 3000 |
   | `landing` | `enduva.de` | 8080 |
   | `landing` | `www.enduva.de` | 8080 |
   | `tiles` | `tiles.enduva.de` | 8080 |

   **DNS** for `enduva.de`: `A` (and `AAAA`, if the server has IPv6) records for `enduva.de`, `www`, `app` and
   `api`, or one wildcard plus the apex, pointing at the Dokploy server. Let's Encrypt can only issue a
   certificate once they resolve. `www.enduva.de` needs its own domain entry (and so its own certificate): the landing
   image answers that host with a permanent `301` to `https://enduva.de`, keeping the path and query (#160). On a
   deployment set up before #160, the owner adds this entry once in the Domains tab and redeploys, then checks
   `curl -sI 'https://www.enduva.de/de/?a=1'` shows `301` and `location: https://enduva.de/de/?a=1`.
   The Dokploy dashboard stays under `soeenplop.dev`.

**`TRUST_PROXY`:** the API honours `X-Forwarded-For` only from these peers (apps/api README, Client IPs). Find
Traefik's address on the server with
`docker inspect dokploy-traefik -f '{{(index .NetworkSettings.Networks "dokploy-network").IPAddress}}'`. Never use
the whole network's subnet. It is required: `deploy/compose.production.yaml` fails to deploy when it is unset or
empty, because with no trusted proxy every request would appear to come from Traefik and all clients would share one
throttle bucket.

**Ingress logs:** Traefik's access log must stay **off** for these hosts — never merely stripping query strings —
because `/auth/confirm` carries a single-use token in its query string, public share URLs (`/s/<token>` on
`app.enduva.de` and `/v1/shares/<token>` on `api.enduva.de`) carry the bearer share token in the request path, and
`tiles.enduva.de` carries map viewport coordinates in the path (deploy README). Check under Dokploy → Web Server →
Traefik that the configuration has no `accessLog` section (there is no field-exclusion or query-stripping fallback).
On deploy, send a synthetic public share request (`GET https://api.enduva.de/v1/shares/<synthetic-token>`) and confirm
Traefik's logs contain no line with the share path or token.

### Request timeouts

AI routine generation (`POST /v1/ai/routine-generations`, #414) and plan generation (`POST /v1/ai/plan-generations`,
#82) are synchronous: the API makes up to two model calls of up to 60 s each, and the web page's server function waits
up to 150 s for it. The request body is small and sent at
once; the slow part is the response. So what matters on each hop is how long it waits for a response, not how long it
waits to receive the request.

| Hop | Timeout that governs a slow response | Default |
| --- | --- | --- |
| Browser → Traefik (`app.enduva.de`, entry point `websecure`) | `respondingTimeouts.writeTimeout` | 0 (none) in Traefik v3 |
| Traefik → `web` | `forwardingTimeouts.responseHeaderTimeout` | 0 (none) |
| `web` server (srvx on Node) | Node `server.timeout` (socket inactivity) | 0 (none) |
| `web` → `api` (`http://api:3000`, not through Traefik) | `AbortSignal.timeout` 150 s, then undici `headersTimeout` | 300 s (undici) |
| `api` server (Express on Node) | Node `server.timeout` | 0 (none) |
| `api` egress transaction | `transaction_timeout` 150 s (`AI_EGRESS_TX_TIMEOUT_MS`) | — |

With these defaults nothing cuts a 150 s generation. Two settings look relevant but are not:

- Traefik's entry-point `respondingTimeouts.readTimeout` (60 s in v3) and Node's `requestTimeout` (300 s) bound
  _receiving_ the request; Go and Node stop applying them once the body has been read. **Don't widen Traefik's
  `readTimeout`:** it would only give slow uploads longer on the shared entry point.
- Traefik's `idleTimeout` (180 s) and Node's `keepAliveTimeout` apply between requests on a kept-alive connection.

The one real risk is a proxy in front of Traefik. The `enduva.de` DNS records point straight at the Dokploy server and
must stay DNS-only: a proxying CDN (e.g. Cloudflare, which ends a request after 125 s by default) would cut generations off.

The iOS app doesn't call this endpoint yet. When it does (app → Traefik `api.enduva.de` → `api`, the same Traefik
timeouts), its `URLSession` request needs a `timeoutIntervalForRequest` above 150 s: the 60 s default is an inactivity
timeout, and the API sends nothing until the generation is done.

**Verify after a deploy that touches this path:** generate a program on `app.enduva.de` with a synthetic account and
confirm it completes. If it fails instead (an error after a minute or more, or a 499/504 in the browser's network tab),
check the `web` container's log (`POST /v1/ai/routine-generations failed`) and Traefik's (`docker logs dokploy-traefik`;
it keeps no access log, see above). Only then look at Traefik's static configuration: on the host it is
`/etc/dokploy/traefik/traefik.yml` (Dokploy → Web Server → Traefik), where `writeTimeout` or
`forwardingTimeouts.responseHeaderTimeout` must be unset (0) or at least `180s`; after a change, Traefik → Reload in
Dokploy.

A deploy that replaces `web` or `api` ends a generation in flight (srvx drains for 5 s on `SIGTERM`); the user sees an
error and can retry.

### Tile proxy

`tiles.enduva.de` (task 0.12f, deploy README → Tile proxy) is part of the compose. Once, **before** the PR that adds
it is merged (otherwise that deploy's smoke test fails on the tile proxy; then finish these steps and re-run the
deploy job):

1. **DNS:** `tiles.enduva.de` resolves to the Dokploy server (already true with the wildcard record).
2. **Domain:** `tiles` → `tiles.enduva.de`, port 8080, HTTPS, Let's Encrypt (table above). The service doesn't exist
   in the saved compose until the first deploy with it, so create it through the Dokploy API (`domain.create` with
   `serviceName: tiles`), as for the other hosts.
3. **Ingress log:** Traefik must not log this host at all, since a tile path next to a client IP or `Referer` tells
   where someone looked at a map. With no `accessLog` section (above) that already holds. An access log must never
   cover `tiles.enduva.de`; there is no field-exclusion fallback.
4. **Check (acceptance of 0.12f):** after the deploy, load `https://tiles.enduva.de/styles/liberty` and a map tile,
   then on the server confirm `docker logs` of the `tiles` container and the Traefik logs contain no line with the
   path, a client IP or a `Referer`. Comment the result in #23.

## First deploy on the one database

The switch from the Supabase-hosted database to the stack's own Postgres is a one-time procedure the owner runs:
[cutover.md](cutover.md). Backups, restores and the catalog sync: [database.md](database.md).

## Food catalog

The catalog is the schema `catalog` of the one database. The API and the worker read it in their normal transactions.
The imports and the scheduled sync connect as `food_catalog_app` through the database's loopback port on the host
(`POSTGRES_HOST_PORT`), see [database.md → Food catalog](database.md#food-catalog). A new database starts with an empty
catalog: search finds nothing until the first import. Barcode lookups still reach Open Food Facts and are cached.

## Changing the stack

- Image, port or command changes go through `deploy/compose.production.yaml` in a PR. A new variable also needs its
  value in Dokploy's Environment tab **before** the merge, or the deploy stops on the missing variable.
- Rollback means rolling forward: revert the change on `main`. Migrations are expand/contract, so the previous
  code runs on the newer schema.
