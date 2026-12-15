# Deploy

Container images and the local compose stack (task 0.12a), and the receipt-gated Dokploy production deploy (task
0.12c, [`06-deployment.md`](../docs/plan/06-deployment.md)). Owner setup and the first deploy:
[`docs/runbooks/deploy.md`](../docs/runbooks/deploy.md). Error tracking runs as a separate compose service,
[`glitchtip/compose.yaml`](glitchtip/compose.yaml) ([runbook](../docs/runbooks/glitchtip.md)).

## Images

One multi-stage [`Dockerfile`](Dockerfile), one target per image. The build context is the repository root, cut
down by an allowlist in [`.dockerignore`](../.dockerignore): only the workspace manifests and the packages the
images build from, without installs, build output or generated sources. At any depth, no dotfile or dot-directory
(`.npmrc`, `.env*`, `.envrc*`, `.ssh/`, `.aws/`, `.config/`, …) and no key or credential-named file gets in.
[`tools/check-docker-context.sh`](../tools/check-docker-context.sh) plants such files and checks that none reaches
the context (CI, `image (api)`). No build step needs a credential.

| Target | Image | Runtime | Runs | Health check |
| --- | --- | --- | --- | --- |
| `api` | `ghcr.io/soeenplop/enduva-api` | distroless Node 24, `nonroot` | `node dist/main.js` (API, port 3000); the worker runs `dist/worker.js` from the same image | `GET /v1/health` (liveness) |
| `web` | `ghcr.io/soeenplop/enduva-web` | distroless Node 24, `nonroot` | `node server.mjs` (srvx: SSR + `dist/client`, port 3000) | `GET /healthz` |
| `landing` | `ghcr.io/soeenplop/enduva-landing` | unprivileged nginx (uid 101) | the prerendered `dist/client` ([`landing.nginx.conf`](landing.nginx.conf), port 8080) | `GET /robots.txt` |
| `tiles` | `ghcr.io/soeenplop/enduva-tiles` | unprivileged nginx (uid 101) | the tile proxy ([`tiles.nginx.conf.template`](tiles.nginx.conf.template), port 8080) | `GET /healthz` |

- **Build:** a shared `deps` stage installs the workspace exactly as CI does (frozen lockfile, no lifecycle scripts),
  then each target builds only its package and its workspace dependencies with Turbo.
- **No dev dependencies at run time:** the API image gets `pnpm deploy --prod` (production dependencies, workspace
  packages copied in). The web build bundles its SSR dependencies, so its image holds `dist/`, `server.mjs` and srvx
  only; `@tanstack/react-start`'s build-time dependencies (Vite, Babel, Prettier) never reach it. The landing page is
  static and needs no Node at all.
- **Pins:** base images by tag and digest (Renovate updates both), actions by commit SHA. In CI also the builder:
  Buildx by release, the BuildKit image and the SBOM scanner by digest.
- **SBOM:** the image attestation comes from the pinned Syft scanner. The web bundle inlines its dependencies, so
  no `package.json` of React, TanStack Start or Seroval is left for a scanner to find: the image carries
  `sbom/web.cdx.json` (CycloneDX: `pnpm sbom --prod`, the web app's production dependency closure from the
  lockfile, plus the build-time packages whose generated or injected code ships, such as the Paraglide runtime
  and Tailwind's CSS; [`apps/web/scripts/sbom.mjs`](../apps/web/scripts/sbom.mjs)), which the scanner merges into
  the attestation.
- **No configuration baked in:** every value comes from the environment at start, so one image runs everywhere.
- **Behind TLS termination** the web server's socket sees the plain-HTTP backend origin. `server.mjs` therefore
  hands every request to the SSR handler at `ENDUVA_WEB_ORIGIN` (the public https origin), so server-function
  calls pass TanStack's `Origin` check. It never reads `X-Forwarded-*`, so no peer can change that origin (#136).
- **No query strings in access logs for `/auth/confirm`:** its URL carries an unspent single-use sign-in token
  until the page replaces it (apps/web README, Sign-in). The ingress must not log it ([deploy runbook → Ingress logs](../docs/runbooks/deploy.md#dokploy-compose-service)).

## Tile proxy

`tiles.enduva.de` (task 0.12f) is a caching nginx in front of OpenFreeMap: map clients load styles, TileJSON,
tiles, glyphs and sprites only from it, never from a third party.

- **Upstream request from an allowlist:** only `Host` and the fixed `User-Agent: enduva-tile-proxy`. No cookie,
  `Referer`, client user agent, `X-Forwarded-*`, `Origin`, `Authorization` or any other client header leaves, and
  only `GET`/`HEAD` are forwarded. Cache hits never reach the upstream at all.
- **Responses:** absolute upstream URLs in styles and TileJSON are rewritten to the public origin
  (`TILES_PUBLIC_ORIGIN`). `Set-Cookie`, `NEL`/`Report-To` (browser reports to Cloudflare) and `Alt-Svc` are dropped.
- **Only map resources:** the paths of OpenFreeMap's layout (styles, TileJSON, vector tiles, glyphs, sprites,
  Natural Earth rasters) are forwarded, without query strings; anything else is a 404 from the proxy.
- **No logs of who loaded which tile:** no access log and no request error log (nginx's error lines name the client
  IP and the path); the container's health check covers liveness. The ingress must not log the host either ([runbook → Tile proxy](../docs/runbooks/deploy.md#tile-proxy)).
- **Cache:** on the container's disk (up to 2 GB), so a deploy starts it empty.
- **Tested** by [`scripts/tiles.test.sh`](scripts/tiles.test.sh) against a local echo upstream (CI, `image (tiles)`).

## CI

[`.github/workflows/images.yml`](../.github/workflows/images.yml): pull requests build all four images without
pushing. A push to `main` builds and pushes them to GHCR, tagged `sha-<commit>`, with provenance and an SBOM attached.
That job is the only one with `packages: write`. The digest is printed in the job summary; deploys reference
`image@sha256:…`, never a tag.

## Local start

Against the **local** database and Supabase stack only (`pnpm --filter @enduva/db db:start`, then `db:reset`), never
the hosted project:

```sh
AUTH_SECRET_KEY="$(supabase status -o json | jq -r .SECRET_KEY)" docker compose -f deploy/compose.yaml up --build --wait
```

| Service | URL |
| --- | --- |
| `api` | http://127.0.0.1:3000/v1/health, `/v1/health/ready` checks the database |
| `web` | http://127.0.0.1:3001 (`/status` shows the API and database) |
| `landing` | http://127.0.0.1:3002/de/, `/en/` |
| `tiles` | http://127.0.0.1:3003/styles/liberty (the real OpenFreeMap behind it) |

- `db-migrate` (the API image's `dist/db-migrate.js`) bootstraps and migrates the local Postgres before
  the API and the worker start, with the development passwords; on a database `db:reset` built it finds nothing to
  do. Set `DB_MIGRATION_GATE` to try the production gate (`tools/receipt-gate.mjs --gate`).
- The API, the worker, `db-migrate` and `db-backup` join the local database's compose network (`enduva-db_default`,
  `ENDUVA_DB_NETWORK` for another one) and reach it as `postgres:5432`: its port is published on the host's loopback
  only, which containers on Linux can't reach. They reach Auth through `host.docker.internal` (on Linux via the
  `host-gateway` entry). The API's issuer stays `http://127.0.0.1:54321/auth/v1`, the `iss` of local tokens, so `auth-forward` relays that
  loopback port inside the API's network namespace to the host.
- Sign-in on `web` talks to the local Auth through `host.docker.internal`. Export the local publishable key first
  (`export ENDUVA_AUTH_PUBLISHABLE_KEY=$(supabase status -o json | jq -r .PUBLISHABLE_KEY)`); without it only
  signed-out pages work. Mailed links point at the stack's `site_url` (the `vite dev` server).
- The worker connects to the local database as `enduva_worker_login` and consumes its `smoke` job at start.
- `db-backup` runs only on request, once: `docker compose -f deploy/compose.yaml run --rm -e BACKUP_ONCE=1 db-backup`
  writes a dump to `deploy/.backups/` (gitignored).
- Stop with `docker compose -f deploy/compose.yaml down`.

## Production stack

- [`compose.production.yaml`](compose.production.yaml): the stack in Dokploy. Dokploy never builds anything and the
  file is never edited there. Images are referenced by digest, every other value comes from the compose's
  Environment in Dokploy, and domains/TLS come from its Domains tab.
- **The database** is part of the stack ([ADR-0010](../docs/adr/0010-self-hosted-postgres.md)): `postgres` (volume
  `postgres-data`, published on the host's loopback only, `POSTGRES_HOST_PORT`), the one-shot `db-migrate` that the
  API and the worker wait for, and `db-backup` (nightly dump to the `db-backups` volume). Operation, backups,
  restores and the catalog sync: [`docs/runbooks/database.md`](../docs/runbooks/database.md).
- [`scripts/deploy.sh`](scripts/deploy.sh) renders it with `ghcr.io/soeenplop/enduva-<image>@sha256:…` and the
  receipt's migration gate (`DB_MIGRATION_GATE`: the baseline and the candidate's migration set) and sends it
  to Dokploy as the compose's raw file, then starts the deploy and waits for its result. Before it changes anything
  it waits until no earlier deployment of the compose is queued or running (`--wait-idle` only waits). It calls the API that the
  Dokploy CLI (v0.30) wraps, using curl. The CLI's own dependencies aren't pinned, and it reads a `.env` file from
  the working directory. `--render-only` prints the rendered file. Tested with a stubbed API in
  [`scripts/deploy.test.sh`](scripts/deploy.test.sh).
- [`scripts/smoke.sh`](scripts/smoke.sh): exactly `200` (no redirects) plus a body marker of the expected service
  for API readiness, the web server and its SSR home page, the landing page, an OpenFreeMap style through the
  tile proxy (its URLs rewritten to the proxy), and
  (with a database URL, in the verifier only) the worker's `smoke` job completed after the start.

## Production deploy (receipt gate)

Schema and application changes reach production only through the pipeline on `main`, never by hand (roadmap
0.12b/0.12c, [`06-deployment.md` → Pipeline](../docs/plan/06-deployment.md#pipeline), runbook
[`deploy.md`](../docs/runbooks/deploy.md)).

- [`images.yml`](../.github/workflows/images.yml) on a push to `main`: publish the images, read the applied
  production history (`baseline`: `GET /v1/health/migrations`, the empty history while
  [`cutover.json`](cutover.json) exists, or a `workflow_dispatch` input), verify the candidate in isolation
  (`verify`), then call the deploy job. The database isn't reachable from GitHub Actions.
- [`scripts/verify-candidate.sh`](scripts/verify-candidate.sh): a fresh local Postgres with the baseline's files
  applied, then the pushed images by digest ([`compose.yaml`](compose.yaml) with
  `API_IMAGE`/`WEB_IMAGE`/`LANDING_IMAGE`/`TILES_IMAGE`) whose `db-migrate` applies the candidate's migrations under
  the same gate as production, the cross-tenant suite, a backup read back, and the smoke tests. Writes the
  production receipt with the baseline.
- [`.github/workflows/deploy-production.yml`](../.github/workflows/deploy-production.yml): one job under the
  `deploy-production` lock in the `production` environment. It checks the sign-up lock and the Storage buckets,
  waits until Dokploy is idle, checks the receipt, deploys the same digests (`deploy.sh`) and runs
  [`scripts/smoke.sh`](scripts/smoke.sh) against the public hosts.
- **`db-migrate` is the last gate.** Under its lock and before any write it reads the ledger and proceeds only if it
  is the receipt's baseline followed by a prefix of the candidate's migrations, with matching checksums. Anything
  else exits non-zero; the API and the worker don't start and the deploy fails.
- The deploy job writes nothing unless its SHA is still the head of `main`, and waits for earlier Dokploy work on
  the compose first. Merged migrations are immutable:
  [`tools/check-migrations-immutable.sh`](../tools/check-migrations-immutable.sh) fails `supabase-bootstrap` when
  one that is already on `main` changes, moves or is deleted.
- [`tools/receipt-gate.mjs`](../tools/receipt-gate.mjs) refuses unless there is a **production** receipt that passed,
  for exactly this SHA, with the same image digests and migration files, and a baseline that is a prefix of those
  files. A staging receipt or a failed or missing one means no production write: re-verify the SHA in isolation. A
  stale baseline (production moved on) is refused by `db-migrate`. Its self-test runs in
  `pnpm --filter @enduva/tools test`.
- The `supabase-bootstrap` CI job is the isolated bootstrap check: a fresh local stack applies every migration from
  scratch and the cross-tenant suite runs against it. Its self-tests and `deploy.test.sh` run in
  `pnpm --filter @enduva/tools test`.
