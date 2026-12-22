# 06 — Deployment & Operations

## Environments

| Env | Landing | Web app | API | Database | Trigger |
| --- | --- | --- | --- | --- | --- |
| **local** | `localhost:5174` | `localhost:5173` | `localhost:3000` | Supabase CLI (`supabase start`, Docker) | `pnpm dev` |
| **staging** *(from G1.6)* | `staging.enduva.de` | `app.staging.enduva.de` | `api.staging.enduva.de` | Supabase Cloud project `enduva-staging` (EU), created in G1.6 | Merge to `main` |
| **production** | `enduva.de` | `app.enduva.de` | `api.enduva.de` | Supabase Cloud production project (EU; exists, credentials in the 1Password Environment `enduva`) | **Until G1.6:** merge to `main` after isolated verification. **From G1.6:** release tag + manual approval |

**Single-environment phase (T25):** until task G1.6 there is no staging environment. Production holds synthetic data only. In the pipeline below, the **isolated candidate environment** takes the place of staging: every push to `main` is verified there (migrations from the production history + candidate migrations, candidate image digests, smoke tests), produces the receipt, and is then deployed to production. From G1.6 on, the full staging → release → production flow below applies.

All of these names (and `errors.enduva.de` for GlitchTip, `tiles.enduva.de` for the tile proxy) point to the Dokploy server via DNS records for `enduva.de`; `www.enduva.de` redirects to `enduva.de`. The product domain moved from `enduva.soeenplop.dev` on 2026-11-28; the Dokploy dashboard itself stays under `soeenplop.dev`. Traefik in Dokploy issues Let's Encrypt certificates per host. Synchronous AI routine generation keeps a request open for up to 150 s; no hop's default cuts it, and the DNS records must stay DNS-only (no proxying CDN with a shorter limit; runbook → Request timeouts).

## Docker Compose

`deploy/compose.production.yaml` is the production stack in Dokploy (0.12c): images by digest, filled in by the deploy script, and env from Dokploy. `deploy/compose.yaml` builds the images and starts them locally against the local Supabase stack (0.12a), and the isolated candidate verifier uses it with the pipeline's digests ([`deploy/README.md`](../../deploy/README.md)).

| Service | Image | Command | Notes |
| --- | --- | --- | --- |
| `api` | `ghcr.io/soeenplop/enduva-api:<tag>` | `node dist/main.js` | Port 3000, health check `/v1/health` |
| `worker` | same image as `api` | `node dist/worker.js` | pg-boss consumers. Scale independently |
| `web` | `ghcr.io/soeenplop/enduva-web:<tag>` | `node server.mjs` (srvx on Node, SSR bundle with its dependencies, pinned in 0.12a) | TanStack Start SSR. Health check `/healthz` |
| `landing` | `ghcr.io/soeenplop/enduva-landing:<tag>` | static server (unprivileged nginx, 0.12a) | Prerendered |
| `tiles` | Caddy/nginx (pinned digest) | caching reverse proxy | `tiles.enduva.de` → OpenFreeMap. Strips cookies, `Referer`, user agents. Disk cache |

- The database is part of the compose file ([ADR-0010](../adr/0010-self-hosted-postgres.md)): `postgres` (volume, host loopback port only), the one-shot `db-migrate` the API and the worker wait for, and the nightly `db-backup` ([database runbook](../runbooks/database.md)). Supabase Cloud provides only Auth and Storage (production, and staging from G1.6).
- Images: multi-stage builds, `pnpm deploy --prod` for minimal node_modules, non-root user, distroless or alpine runtime.
- Labels/domains are configured in Dokploy (via CLI). Env vars come from Dokploy's environment settings.

## Pipeline

```mermaid
flowchart LR
  PR[PR] --> CI[CI: lint · typecheck · test · build]
  CI --> MERGE[merge to main]
  subgraph PRE["until G1.6: one run per push to main (T25)"]
    IMG0[Build + push images<br/>by digest] --> ISO[Isolated candidate env<br/>prod baseline + candidate]
    ISO --> REC0[Receipt<br/>SHA + digests + migration set]
    REC0 --> GATE0{receipt valid for exact SHA,<br/>digests, migration set?}
    GATE0 -- yes, under prod lock --> MIG0[deploy same digests → prod]
    MIG0 --> DEP0[db-migrate in the stack:<br/>ledger = baseline + prefix of the set?]
    GATE0 -- no --> STOP0[refuse: no production write]
  end
  subgraph RUN["from G1.6: one run per push to main"]
    IMG[Build + push images<br/>by digest] --> MIG_S[db-migrate → staging]
    MIG_S --> DEP_S[deploy digests → staging]
    DEP_S --> SMOKE[Smoke tests]
    SMOKE -- pass --> RECEIPT[Staging receipt<br/>SHA + digests]
    RECEIPT --> RP[release-please<br/>release PR via GitHub App token]
    RP -- pending release --> VER[candidate verifier<br/>for the release PR merge SHA]
    VER --> TAG[tag + release on the verified SHA]
    TAG --> APPROVE{production environment<br/>manual approval}
    APPROVE --> GATE1{receipt valid for exact SHA,<br/>digests, migration set? db-migrate:<br/>ledger = baseline + prefix?}
    GATE1 -- yes, under prod lock --> MIG_P[db-migrate → prod]
    GATE1 -- no --> REVER[re-verify same SHA in isolation<br/>against current prod baseline]
    MIG_P --> DEP_P[deploy same digests → prod]
  end
  MERGE --> PRE
  MERGE -- "after G1.6" --> RUN
```

- **Serialised pipeline:** the `main` pipeline runs in one `concurrency` group (`main-pipeline`, `cancel-in-progress: false`), so runs never overlap: a later push waits until the earlier run has finished.
- **Migrations are bound to the SHA:** a receipt records the migration head it was tested with. Staging and production only ever apply the migrations **from the checkout of the SHA being deployed**.
- **Candidate verification when staging has moved on:** if a pending release has no receipt and shared staging already runs a newer commit (e.g. a newer push with a new migration was processed first), the candidate is **not** tested on shared staging. Instead the job starts an **isolated candidate environment** in CI: a fresh local Postgres (with the local Supabase stack for Auth and Storage), the production baseline's migration files applied, then the candidate's image digests via `compose`, whose `db-migrate` applies the candidate's migrations under the production gate, followed by the cross-tenant suite, a backup read back and the same smoke tests. That produces the receipt.
- **Release candidate = tested SHA:** release-please only runs `release-pr` (open/update the release PR) on every push. The release step is **driven by the pending release, not by the run's own SHA**: it looks up the merged release PR still labelled `autorelease: pending` and takes **its merge commit SHA**, which is exactly the SHA release-please will tag. It calls the **candidate verifier** (see below) for that SHA. Then the workflow **creates the tag and GitHub release itself on exactly that SHA** (`gh release create vX.Y.Z --target <verified-sha>` with the changelog section from the release PR) and relabels the PR `autorelease: tagged`. release-please is configured with `skip-github-release: true`, so it only maintains the release PR and changelog and **never chooses a tagging candidate**. The verified SHA and the published SHA are therefore the same by construction.
- **No lost releases:** because the release step works from the `autorelease: pending` label, it doesn't matter which run handles it. If GitHub cancels a queued run (only one pending run per concurrency group is kept), the next push, an hourly scheduled run or a manual `workflow_dispatch` picks up the pending release. Retries use the same lookup, so a retry can never publish a different candidate.
- **Strict ordering in one run:** every push to `main` runs build → staging migrations → staging deploy → smoke tests → **staging receipt** → release-please → (only if a release was created) production. A release can therefore never be created before its commit passed staging. The receipt (release SHA + image digests + smoke result) is stored durably as a GitHub deployment status + artifact.
- **Production requires a receipt (both paths):** before **any** production write, the job looks up the receipt for the **exact SHA** (the push SHA in the continuous phase, the release SHA from G1.6) and checks that its image digests and migration set match and that its baseline is a prefix of that set. The database isn't reachable from GitHub Actions (ADR-0010), so the history check runs in the stack: the deploy renders the receipt's baseline and migration set into the compose file, and `db-migrate`, under its lock and before any write, proceeds only if the applied history is that baseline followed by a prefix of the set; otherwise the API and the worker don't start and the deploy fails. The baseline comes from `GET /v1/health/migrations` (or a `workflow_dispatch` input when the API is down). A missing, failed or mismatched receipt makes it **refuse** to migrate or deploy. In the continuous phase this is an unattended job; from G1.6 it additionally requires manual approval in the protected `production` environment.
- **Candidate verifier (single code path for release, retries and recovery):** there are two kinds of receipt. A **staging receipt** proves the candidate ran on staging. A **production receipt** proves it was verified against the **current production baseline** (the applied production migration history). **Only a production receipt can authorise a production write.** For a production promotion the verifier (1) reuses an existing production receipt for the SHA only if its recorded baseline equals the current production history. Otherwise (2) it verifies the same SHA in the **isolated candidate environment** against the current production baseline (production history replayed, then the candidate's migrations and image digests, same smoke tests), which produces a new production receipt. A staging smoke test on its own never produces a production receipt. For a staging deploy, staging may be used directly only if it runs **exactly** that SHA (image digests **and** applied migration history identical to the candidate's), because a failed deploy can leave old images on a newer schema. Otherwise the isolated environment is used as well. The candidate is **never** deployed back onto shared staging.
- **Recovery:** if anything fails after the release was created (e.g. a flaky smoke test), the fix is to **re-run the failed jobs** of that run, or to start a `workflow_dispatch` "promote release" workflow with the tag. Both go through the candidate verifier. No manual tagging.
- **Release PR checks:** release-please authenticates with a **GitHub App token** ("Enduva Release" app, installed only on this repo with contents + pull-requests write), not `GITHUB_TOKEN`. Its release PRs therefore trigger the required checks normally, and the PR can be merged under the ruleset like any other PR.
- **Promote, don't rebuild:** every image is referenced **by digest** (`…@sha256:…`). Production deploys exactly the digests from the receipt. 0.12c/0.12d prove that the Dokploy CLI deploys a pinned digest (compose file rendered with digests, then `dokploy compose` deploy).
- **Receipt edge cases (0.12c/0.12d acceptance):** a staging receipt (or a staging smoke test alone) is never accepted for production, and a retry after migrations succeeded but the image deploy failed re-verifies against the advanced production baseline instead of reusing the old receipt.
- **0.12d acceptance:** run the whole release chain from a generated release PR (required checks start automatically) through merge, verification, tagging and deploy **against the isolated rehearsal target**, including a **failing smoke test** (no release, no deploy, recovery via re-run). The live staging → approved-production exercise with **deliberately slow staging** happens in G1.6.
- **Serialisation:** GitHub Actions `concurrency` groups per environment (`deploy-staging`, `deploy-production`) so migrations and deploys never overlap. Migrations run in the deployed stack (`db-migrate`) before the new API and worker start.

- Deploys go through `deploy/scripts/deploy.sh` (0.12c): it stores the rendered compose file (`compose.update`, source `raw`), starts `compose.deploy` and waits for the deployment's status. It uses the same Dokploy API that the Dokploy CLI v0.30.x wraps, but calls it with curl: the CLI's dependencies aren't pinned, and it reads a `.env` file from the working directory.
- Migrations are **expand/contract** (backwards-compatible), so a deploy never breaks the previous API version during rollout.
- Apple builds: built and signed locally (Xcode 27) or on GitHub's macOS runners (public repos get them for free). **Pinned upload path (0.11b):** the manually started workflow [`testflight.yml`](../../.github/workflows/testflight.yml) on the `xcode-27` runner, with the same Xcode as CI. It runs `xcodebuild archive` (Release, manual signing with one Apple Distribution certificate stored in the environment's secrets and App Store profiles that `tools/asc-profiles.mjs` fetches or creates through the App Store Connect API key; no `-allowProvisioningUpdates`, so Xcode never creates certificates), then `xcodebuild -exportArchive` with `method app-store-connect`, `destination upload`. The build number is the workflow's run number. The key and certificate live in the GitHub environment `testflight` (`ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8`, `APPLE_DIST_CERT_P12_BASE64`, `APPLE_DIST_CERT_P12_PASSWORD`); the job writes them to `$RUNNER_TEMP` and a temporary keychain and deletes both after the job. App IDs and their capabilities are registered by the owner in the developer portal. Builds go to the internal TestFlight group "Intern" by automatic distribution ([runbook](../runbooks/testflight.md)). (`notarytool` is for macOS notarisation and is not used.)
- **iOS sign-in:** Release builds use the production Supabase project and API (`apps/apple/Config/Release.xcconfig`, public values only). Google sign-in returns to `de.enduva.app://auth-callback`, which must be on production Auth's redirect allow-list (`tools/supabase-auth-bootstrap.mjs`).

## Supabase

- **Local:** `pnpm --filter @enduva/db db:start` (ADR-0010): the application database in a plain Postgres container with the migrations of `db/migrations` and the seed `db/seed.sql`, Auth and Storage from `supabase start` (synthetic users in `supabase/seed.sql`). `db:reset` gives a clean application database.
- **Cloud:** the production project in an EU region now, and a staging project from G1.6. Auth configuration (redirect URLs, Google OAuth client, email templates de/en, SMTP via a transactional mail provider) lives in `supabase/config.toml` where possible and is otherwise documented.
- **Sign in with Apple (web):** one Apple Services ID with the Supabase callback URL per environment. Apple's client secret is a JWT that expires after at most six months, so a **scheduled GitHub Action** regenerates it monthly from the Apple key (`.p8`, stored as an Actions secret) and updates the Supabase Auth config of **every existing project** (production now, staging from G1.6) via the Management API. Rotation smoke test: a token request to Apple with the new secret and a dummy code must fail with `invalid_grant` (secret accepted), not `invalid_client`. A failed rotation alerts the owner. The lead agent maintains the workflow, and the owner owns the Apple key.
- **Connections:** the API and the worker connect directly to the stack's Postgres over the compose network, as `enduva_api_login` and `enduva_worker_login` (ADR-0010); identity stays transaction-local, so a pooler can be added later. The worker uses pg-boss in its default **polling** mode (no `LISTEN/NOTIFY`). The verifier checks that the worker enqueues and consumes its `smoke` job; the production database isn't reachable from CI.
- **Connection budget:** API pool ≈ 10 per replica, worker ≈ 5 per replica (pg-boss maintenance included). The total stays below Postgres's `max_connections` (100) with headroom for migrations, the backup, the catalog sync and admin. Documented in `deploy/README.md` and revisited when scaling replicas.
- **Storage buckets:** `avatars`, `activity-files`, `meal-photos` (retention policy), `exports` (download window of 24 hours after the export is built, then removed by the worker's cleanup), **all private**: no Storage policies for `anon`/`authenticated`, and no public or signed download URLs. Objects are served only through the API (see architecture). Checked by a test that tries direct reads with a user JWT.
- **Plan:** Free for production until G1, and Free for staging once it exists (no real data before then). Production moves to **Pro** when G1 passes (no pausing); since ADR-0010 that only matters for Auth and Storage. See T13a.

## Secrets & configuration

| Where | What |
| --- | --- |
| 1Password Environments | Local `.env` files (Supabase local keys, OpenAI key, map style URL (OpenFreeMap by default, no key), Google + Apple OAuth) mounted per developer |
| GitHub Actions secrets and variables (per environment) | `production` (0.12c, [deploy runbook](../runbooks/deploy.md)): secrets `SUPABASE_SECRET_KEY` (Storage bucket check), `DOKPLOY_API_KEY`; variables `DOKPLOY_URL`, `DOKPLOY_COMPOSE_ID`, `SUPABASE_PROJECT_REF`, `SUPABASE_PUBLISHABLE_KEY`. GHCR via `GITHUB_TOKEN`. `testflight` (0.11b, [TestFlight runbook](../runbooks/testflight.md)): secrets `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8` (App Store Connect API key, Admin role). `apple-secret-rotation` (0.14, [bootstrap runbook](../runbooks/supabase-bootstrap.md#sign-in-with-apple-task-014)): secrets `SUPABASE_ACCESS_TOKEN`, `APPLE_SIGNIN_TEAM_ID`, `APPLE_SIGNIN_KEY_ID`, `APPLE_SIGNIN_P8`; variable `SUPABASE_PROJECT_REF` |
| Dokploy environment | Runtime env for `api`, `worker`, `web` and the database services (database passwords, Supabase URL + publishable key, OpenAI key, GlitchTip DSN, the Sign in with Apple key and token encryption key for `api` and `worker`, …) |

- `.env.example` per app documents every variable. The API validates env at boot with Zod and refuses to start if something is missing.
- Gitleaks in CI. The repo is public, so **never** commit real values.

## Observability & operations

- **Logs:** pino JSON → Dokploy log viewer. Request IDs propagated to clients in the `x-request-id` header. Logs never contain health payloads or tokens. Client IPs are truncated. **Tile and share paths** are not logged together with client IPs or referrers anywhere (API, tile proxy, Traefik ingress); see 0.12f.
- **Errors:** self-hosted **GlitchTip** (separate Dokploy compose stack with its own Postgres + Valkey, at `errors.enduva.de`, task 0.12e; [`deploy/glitchtip/compose.yaml`](../../deploy/glitchtip/compose.yaml), [runbook](../runbooks/glitchtip.md)) for API, worker, web, landing and iOS, via the Sentry SDKs with a shared privacy scrubber (`packages/error-tracking`). Its database is backed up daily with 30-day retention. Alerts go out by email.
- **Uptime:** health checks in Dokploy plus an external uptime monitor (e.g. Uptime Kuma on Dokploy) for landing, app and API.
- **Backups:**
  - *Database:* the stack's `db-backup` service dumps the whole database nightly (`pg_dump -Fc` plus the roles, 14 days on a host volume; [database runbook](../runbooks/database.md#backups)). Encryption with `age` and the off-host copy are G1 prerequisites (G1.4, #32); point-in-time recovery is decided with them.
  - *Storage objects:* database backups only contain Storage **metadata**, not the files. Buckets with irreplaceable data (`activity-files` originals, `avatars`) are synced nightly to encrypted object storage (e.g. `rclone` with server-side encryption), with 30-day retention. `meal-photos` (deleted after recognition per retention policy) and `exports` (temporary) are **not** backed up.
  - *Deletions vs. restores:* account deletions are recorded in a deletion log. After any restore, the log is replayed so deleted users stay deleted (GDPR).
  - *Restore drill:* restore DB + objects into a scratch project in maintenance mode, **replay the entire privacy event log** (idempotent, not just events newer than the backup) **before any API or worker starts**, verify, then serve (task G1.4 before real data, again on production backups in 5.2, then at least twice a year).
  - *Privacy event log* (account deletions, consent changes, completed health-data purges) is the schema `privacy_log` of the same database (ADR-0010), so a restore rolls it back with the data. What must survive a restore (account deletions, revoked sessions) is recorded in Supabase Auth and reconciled before the replay; consent withdrawals and purges after the backup are the accepted gap ([ADR-0010 → Restores](../adr/0010-self-hosted-postgres.md#restores-and-the-rollback-boundary)).
- **Runbooks** in `docs/runbooks/`: deploy and rollback ([deploy.md](../runbooks/deploy.md)), backups, restore and the catalog sync ([database.md](../runbooks/database.md)), the one-time switch to the stack's database ([cutover.md](../runbooks/cutover.md)), rotate keys, AI emergency stop (the AI kill switch in the admin area, [database.md → Admins](../runbooks/database.md#admins)).
