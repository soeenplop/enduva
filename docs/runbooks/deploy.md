# Production deploy

Roadmap 0.12c, single-environment phase (T25). Every push to `main` runs one pipeline
([`images.yml`](../../.github/workflows/images.yml)), one push at a time (`main-pipeline`):

1. **publish**: builds the three images and pushes them to GHCR (private). Each digest is handed on as an artifact.
2. **baseline**: reads the migration history production has applied (read-only).
3. **verify (isolated candidate)**: a fresh Supabase local stack in CI replays exactly that history, applies the
   candidate's remaining migrations and runs the cross-tenant suite. Then it starts the pushed images **by digest**
   and runs the smoke tests, including the worker's queue round trip. Only if all of that passes does it write the
   production receipt ([`verify-candidate.sh`](../../deploy/scripts/verify-candidate.sh)).
4. **deploy (production)** ([`deploy-production.yml`](../../.github/workflows/deploy-production.yml)), under the
   `deploy-production` lock:
   1. checks the sign-up lock;
   2. migrates production, gated by the receipt;
   3. deploys the **same digests** to Dokploy;
   4. runs the smoke tests against the public hosts.

Agents never deploy, migrate or call Dokploy or Supabase by hand. Production changes only through this pipeline.

## What refuses a production write

- No receipt (the verifier failed or didn't run): the deploy job doesn't start.
- A receipt for another SHA, other digests, another migration set, or one verified against a different production
  history ([`receipt-gate.mjs`](../../tools/receipt-gate.mjs)): the job stops before `supabase db push`.
- Sign-up is not locked on production: the job stops before any write.
- Production has applied a migration that the candidate doesn't contain: the verifier refuses.
- The run's SHA is no longer the head of `main` (e.g. a re-run of an older run): the deploy job writes nothing and
  leaves production to the newer run, so a re-run can't roll production back.
- A migration file already on `main` was changed, renamed or deleted: CI fails (`supabase-bootstrap`). Applied migrations are
  immutable, because the verifier replays production's history from the files in the checkout.

**Re-runs:** if a deploy fails after its migrations went through, production's history has moved on and the old
receipt is stale. "Re-run failed jobs" is then refused by the gate. Use **"Re-run all jobs"** (or push again): the
verifier checks the same SHA again against the new history and writes a fresh receipt.

## Owner setup (once)

### GitHub: environment `production`

Settings → Environments → **New environment** `production`. Under deployment branches, choose **Selected
branches** and add `main` only. No required reviewers until G1.6.

| Kind | Name | Value |
| --- | --- | --- |
| Secret | `SUPABASE_DB_URL` | Session pooler URL as `postgres`, with TLS: `postgresql://postgres.<project-ref>:<database password>@aws-<n>-<region>.pooler.supabase.com:5432/postgres?sslmode=require` (Dashboard → Connect → Session pooler). The GitHub runners have no IPv6, so don't use the direct URL. The scripts refuse a URL without `sslmode=require` or `verify-full` |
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

### Supabase: TLS

Dashboard → Database → Settings → **SSL Configuration**: turn **Enforce SSL on incoming connections** on. All
database URLs below then need TLS, and carry it:

- `psql` and the Supabase CLI (CI): `?sslmode=require`. The connection is encrypted; the certificate isn't checked
  against Supabase's CA.
- node-postgres (API, worker): `?sslmode=require&uselibpqcompat=true`. Without `uselibpqcompat`, node-postgres 8
  treats `require` as `verify-full` against the system CAs, which Supabase's certificate doesn't chain to, so the
  connection fails. With it, `require` means the same as for `psql`. Checking against Supabase's CA
  (`verify-full` with `sslrootcert`) needs the CA file in the image and is a follow-up.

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
   | `API_DATABASE_URL` | Transaction pooler, port **6543**: `postgresql://enduva_api_login.<project-ref>:<api password>@aws-<n>-<region>.pooler.supabase.com:6543/postgres?sslmode=require&uselibpqcompat=true` |
   | `WORKER_DATABASE_URL` | Session pooler, port **5432**: `postgresql://enduva_worker_login.<project-ref>:<worker password>@aws-<n>-<region>.pooler.supabase.com:5432/postgres?sslmode=require&uselibpqcompat=true` |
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
   | `FOOD_CATALOG_DB_PASSWORD` | Required. Dedicated catalog bootstrap password, used by Postgres and the one-shot `food-catalog-migrate`. Use a random URL-safe value (`openssl rand -hex 32`). Postgres keeps the initial value on its volume. Change the database role password as well if rotating it |
   | `FOOD_CATALOG_APP_PASSWORD` | Required. Separate random URL-safe password for the least-privilege catalog login used by the API and worker. The provisioner sets it on each deploy |
   | `PRIVACY_LOG_DB_PASSWORD` | Owner password of the stack's own `privacy-log` Postgres (privacy event log, [ADR-0007](../adr/0007-privacy-event-log.md)), used only by the one-shot `privacy-log-migrate`: a long random value without URL-reserved characters (`openssl rand -hex 32`). Set once, before the first deploy that has the service; Postgres keeps the first value, so changing it later needs `ALTER ROLE` inside the container too |
   | `PRIVACY_LOG_APP_PASSWORD` | Password of the log's runtime role `privacy_log_app` (INSERT and SELECT only), used by the API and the worker. Same format (`openssl rand -hex 32`), different from the owner password. `privacy-log-migrate` sets it on every deploy, so rotating it is a redeploy |
   | `COMPOSE_PROFILES` | `privacy-log`: starts the privacy event log's Postgres and its one-shot `privacy-log-migrate` ([ADR-0007 → Modes](../adr/0007-privacy-event-log.md#modes)). Leave it out only together with `PRIVACY_LOG_ENABLED=false`: an enabled API without its log refuses to start (missing password) or isn't ready (`503 privacy_log_unavailable`), which fails the deploy's smoke test |
   | `PRIVACY_LOG_ENABLED` | Optional, default `true`. `false` runs the stack without the privacy event log (no profile, no log passwords needed): deletions and consent changes are not logged, readiness reports `"privacyLog": "disabled"` and the restore replay refuses to run, so a restore can bring deleted accounts and withdrawn consents back. An owner decision; see ADR-0007 → Modes |
   | `TURNSTILE_SECRET` | Secret of the production Cloudflare Turnstile widget (`0x4AAAAAAGXBOONCBWDjvHnR`, the same one Supabase Auth uses). API only (`POST /v1/contact`). The widget in Cloudflare must list both `app.enduva.de` and `enduva.de` |
   | `RESEND_API_KEY` | Sending-only Resend API key (the same one Supabase Auth and GlitchTip send with). API only (`POST /v1/contact`) |
   | `OPENAI_API_KEY` | OpenAI API key of the Enduva project (T17). API and worker. Never logged |
   | `AI_MODEL_FAST`, `AI_MODEL_SMART`, `AI_MODEL_VISION` | OpenAI model ID of each role, currently `gpt-6.1-terra` for all three (owner decision, 2026-12-07). API and worker; set together with the key |
   | `API_GLITCHTIP_DSN`, `WORKER_GLITCHTIP_DSN`, `WEB_GLITCHTIP_DSN` | DSNs of the GlitchTip `api`, `worker` and `web` projects, or empty (error tracking off) |

   Fixed in `deploy/compose.production.yaml`, not in Dokploy: `ENDUVA_WEB_ORIGIN=https://app.enduva.de` and the
   production Turnstile site key `ENDUVA_TURNSTILE_SITE_KEY=0x4AAAAAAGXBOONCBWDjvHnR` (public; its secret is set in
   Supabase Auth by the bootstrap and in Dokploy as `TURNSTILE_SECRET` for the contact form).

   Generate both login passwords (32+ random characters) in your password manager now. You set them in the
   database after the first deploy.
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

## First deploy

Prerequisites: the Auth bootstrap is done ([supabase-bootstrap.md](supabase-bootstrap.md)), its sign-up lock check
passed, and the setup above is complete.

1. The first merge to `main` after the setup runs the pipeline. The baseline is empty, so the verifier checks every
   migration from scratch. The deploy job then applies them to production and deploys.
2. The smoke tests of this first run **fail on API readiness**: the login roles exist now, but have no password
   yet. That's expected.
3. In the Supabase SQL editor, set the passwords you put into the Dokploy URLs:
   `alter role enduva_api_login password '<api password>';` and
   `alter role enduva_worker_login password '<worker password>';`
4. Open the failed run and choose **Re-run all jobs**. The verifier checks the same SHA against the history that
   now exists. The gate passes, `db push` has nothing left to apply, and the deploy and smoke tests go green.
5. Comment in #20 with the run link.

## Food catalog

Set both catalog passwords in Dokploy before deploying this stack. The API and worker connect using
`FOOD_CATALOG_DATABASE_URL` as `food_catalog_app`. The catalog has its own persistent volume and internal network.
Provisioning prepares the schema before either process starts. On first deploy, the catalog is empty until the
operator imports the datasets. Existing catalog rows in Supabase remain available to processes that run without
`FOOD_CATALOG_DATABASE_URL`. Newly scanned barcodes are cached on the database the API is configured to use.

For country filtering and retailer priority, apply the profile migration and refresh the scheduled importer and full snapshot before enabling the settings in clients. OFF sales countries and store tags are stored in the display metadata. Single-country searches exclude products with unknown sales countries. Barcode lookups and BLS entries remain available.

For photos and product designations, deploy the tiles proxy and catalog provisioner first. The provisioner
adds the optional `display` column to the dedicated catalog. Update the [scheduled importer](../../packages/db/README.md#scheduled-dach-catalog-sync)
to this release and run a full refresh to backfill existing products (set `full_month` in
`catalog_migrations.sync_state` to an empty string before running the job). Search never queries OFF. Selected
front photos are fetched through the first-party proxy, cached by barcode and revision, and credited to
[Open Food Facts contributors](https://world.openfoodfacts.org/data) under [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/).

Generate the import SQL on an operator machine with the repository dependencies installed. Verify and pin the OFF
snapshot's digest as described in the [database README](../../packages/db/README.md#open-food-facts-dataset).

```sh
node packages/db/scripts/import-bls.mjs --out bls.sql
node packages/db/scripts/import-off.mjs --source openfoodfacts-products.jsonl.gz --sha256 <hex> --limit all --out off.sql
```

On the Dokploy host, use the running stack's `food-catalog` container name. Run the imports after
`food-catalog-migrate` succeeds. The local Compose stack can use the same commands with its own container name.

```sh
docker exec -i <food-catalog-container> psql -U food_catalog -d food_catalog -v ON_ERROR_STOP=1 -q < bls.sql
docker exec -i <food-catalog-container> psql -U food_catalog -d food_catalog -v ON_ERROR_STOP=1 -q < off.sql
```

For repeat imports and OFF deltas, follow the database README. Keep the catalog volume across redeploys. The
upstream imports can rebuild the dataset. Back up the volume if you also need to preserve the barcode cache.

## Changing the stack

- Image, port or command changes go through `deploy/compose.production.yaml` in a PR. A new variable also needs its
  value in Dokploy's Environment tab **before** the merge, or the deploy stops on the missing variable.
- Rollback means rolling forward: revert the change on `main`. Migrations are expand/contract, so the previous
  code runs on the newer schema.
