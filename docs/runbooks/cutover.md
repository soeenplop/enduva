# Cutover to the one database

The one-time switch of production from the Supabase-hosted database to the stack's own Postgres
([ADR-0010 → Cutover](../adr/0010-self-hosted-postgres.md#cutover-fresh-start-a-single-switch)). A fresh start: no data
is migrated. Supabase keeps Auth and Storage.

**The owner runs or approves every step.** Agents prepare the PR and this runbook, and never touch production, Dokploy
or the Supabase project. Steps 1 to 3 can be undone; step 4 is the point of no return.

## 0. Before

- The step-3 PR (#660) carries step 4 merged into it, and the combined head has a `Verdict: LGTM`, green required
  checks and no open blockers (ADR-0010 → Cutover). It is **not merged yet**: its merge is the switch.
- `deploy/cutover.json` (`{"baseline": "empty"}`) is in that head. While it exists, the pipeline verifies the full
  migration set from an empty history.
- A time for the switch is set. The app is unusable for the owner from the merge until step 4.

## 1. Prepare (reversible)

Nothing here changes what runs in production.

1. **Dokploy → project `enduva` → compose `production` → Environment.** Add these **next to** the existing variables;
   remove nothing yet. Each password: `openssl rand -hex 32`, each a different one.

   | Variable | Value |
   | --- | --- |
   | `POSTGRES_PASSWORD` | the new database's superuser, used only by `db-migrate` |
   | `DB_MIGRATOR_PASSWORD` | login `enduva_migrator` |
   | `DB_API_PASSWORD` | login `enduva_api_login` |
   | `DB_WORKER_PASSWORD` | login `enduva_worker_login` |
   | `DB_BACKUP_PASSWORD` | login `enduva_backup` |
   | `FOOD_CATALOG_APP_PASSWORD` | already set; kept, now the catalog login of the one database |
   | `AUTH_USERS_CREATED_AFTER` | the current time in UTC, `date -u +%Y-%m-%dT%H:%M:%SZ`. Until it is removed, the API refuses every Auth user created at or before it, so no session from before the switch writes into the new database. The worker also pauses its Storage sweeps, which would otherwise delete the old stack's objects that the new database doesn't name; a rollback needs them |

   Save without deploying.
2. **GitHub → Settings → Environments → `production`:** add the secret `SUPABASE_SECRET_KEY`, a dedicated production
   secret key (Supabase dashboard → API Keys → Secret keys → new key, e.g. "pipeline"). The deploy job reads the
   Storage buckets with it. Keep `SUPABASE_DB_URL` until step 5.
3. **Storage buckets.** No migration creates them any more. From a checkout, with the project ref and the secret key
   of step 2: `SUPABASE_PROJECT_REF=… SUPABASE_SECRET_KEY=… node tools/supabase-auth-bootstrap.mjs --buckets` (a dry
   run). If it lists differing buckets, run it again with `--apply`. `--buckets` uses only the Storage API and never
   changes the Auth configuration. The deploy job fails on any difference.
4. **Sign out everywhere:** on the iPhone (its sign-out also revokes the Watch) and on the web. No client should hold
   a session across the switch.

**Undo:** remove the new variables and the GitHub secret again.

## 2. Switch (reversible)

1. Tell the lead to merge the PR (`gh pr merge <n> --merge --match-head-commit <sha>`). That push to `main` runs the
   pipeline: `baseline` reports the empty history (cutover.json), `verify` checks the full migration set in
   isolation, `deploy` checks the sign-up lock, the buckets and the receipt, and sends the new compose to Dokploy.
2. In the stack, `postgres` starts on a new volume, `db-migrate` builds the database (roles, schemas, all migrations),
   then the new `api` and `worker` replace the old ones, and `db-backup` starts. The smoke tests run against the public
   hosts.
3. The old `food-catalog` and `privacy-log` containers are no longer in the compose file. They may keep running as
   orphans; their volumes stay either way, and nothing connects to them. They go in step 5.
4. The old Supabase database is untouched.

If the deploy fails, read the job log and the `db-migrate` log in Dokploy. A failed migration needs a fixed PR; the
rollback below is always available.

## 3. Verify (reversible)

1. `curl -s https://api.enduva.de/v1/health/ready` answers `{"status":"ok","privacyLog":"enabled"}`, and
   `curl -s https://api.enduva.de/v1/health/migrations` lists the 13 baseline files.
2. Signing in with the old account works at Auth, but every API call answers `401 unauthorized` (the guard).
3. Create a synthetic test account, which Auth creates after the guard time:
   `node tools/synthetic-accounts.mjs create cutover --apply` ([supabase-bootstrap.md](supabase-bootstrap.md)).
   With it, on the installed TestFlight build and on `app.enduva.de`:
   - sign in, finish onboarding, sync a workout from the iPhone, and see it on the web;
   - search the food catalog. It is empty until the first import ([database.md → Food catalog](database.md#food-catalog));
     a barcode scan still works;
   - link the Watch, then sign out on the iPhone: the Watch locks;
   - delete the account in the app. Within a minute the worker purges it: the account is gone at Auth
     (`node tools/synthetic-accounts.mjs list`).
4. Load the food catalog and install the sync's cron job ([database.md → Food catalog](database.md#food-catalog)).
5. The next morning: the `db-backup` log shows `backup enduva-<time>.dump written`
   ([database.md → Backups](database.md#backups)).

**Rollback up to here** (old account, old variables, volumes and Supabase database are all still in place): revert the
merge on `main` in a PR (`git revert -m 1 <merge sha>`) and let the lead merge it. The reverted pipeline deploys the
previous stack with the old variables. Then remove `AUTH_USERS_CREATED_AFTER`. The new `postgres-data` and
`db-backups` volumes stay unused; remove them in Dokploy when convenient.

## 4. Point of no return

From here the old data has no account any more, so recovery is forward only.

1. Supabase dashboard → Authentication → Users: delete the old account.
2. Create the account again: Authentication → Users → **Add user** → Create new user (same e-mail, auto-confirm).
3. Dokploy → Environment: remove `AUTH_USERS_CREATED_AFTER`, then redeploy (Dokploy → **Deploy**: the stored
   compose with the same digests; `db-migrate` finds nothing to apply). The worker's Storage sweeps run again: within
   an hour they remove the old stack's stream revisions, import originals, meal photos and export ZIPs that no row
   names.
4. Sign in on the iPhone, the web and the Watch, reconnect Hevy (Settings → Hevy, the API key) and let it re-sync.
5. Comment the result in #608: run link, checks of step 3, time of the switch.

## 5. Cleanup (at least 7 days later)

1. **Repository:** a PR deletes `deploy/cutover.json`. From then on, a `baseline` job that can't reach
   `GET /v1/health/migrations` fails instead of using the empty history.
2. **Dokploy → Environment:** remove `API_DATABASE_URL`, `WORKER_DATABASE_URL`, `FOOD_CATALOG_DB_PASSWORD`,
   `PRIVACY_LOG_DB_PASSWORD`, `PRIVACY_LOG_APP_PASSWORD`, `PRIVACY_LOG_ENABLED` and `COMPOSE_PROFILES`.
3. **Dokploy host:** stop and remove the orphaned containers and their volumes. List them first:
   `docker ps -a --filter label=com.docker.compose.project=<project> --format '{{.Names}}'` and `docker volume ls`.
   Remove only the `food-catalog` and `privacy-log` containers and the `food-catalog-data` and `privacy-log-data`
   volumes.
4. **GitHub → Environments → `production`:** remove the secret `SUPABASE_DB_URL`.
5. **Supabase project → SQL editor**, as `postgres`: the old Enduva schemas and roles. List the roles first:
   `select rolname from pg_roles where rolname like 'enduva%' or rolname in ('food_catalog_app', 'privacy_log_app');`

   ```sql
   drop schema app cascade;
   drop schema pgboss cascade;
   -- For each role listed above:
   reassign owned by <role> to postgres;
   drop owned by <role>;
   drop role <role>;
   ```

   Auth (`auth`) and Storage (`storage`) stay.
6. **Supabase Storage:** delete what the sweeps don't cover (`avatars`): the folders named after the old
   account's user ID.
7. **Supabase database password:** rotate it (Dashboard → Database → Settings). Nothing of ours uses it any more.
