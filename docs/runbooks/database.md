# The production database

Operating the stack's own Postgres ([ADR-0010](../adr/0010-self-hosted-postgres.md)): access, backups, restores and
the food catalog. Everything here runs on the Dokploy host as the owner or with the owner's approval. Agents never
run it against production; drills use a scratch environment (below).

## Access

The `postgres` service publishes its port on the host's **loopback interface only**
(`127.0.0.1:${POSTGRES_HOST_PORT:-5433}`), so it is reachable from the host itself (an SSH session, the catalog's cron
job) and never from the network.

Most steps below use Docker Compose on the stack. Find the project and its compose file once:

```sh
docker compose ls          # NAME is the project, CONFIG FILES the compose file Dokploy deployed
dc() { docker compose -p <project> -f <compose file> "$@"; }
```

`dc` reads the variables from the `.env` file next to the compose file, which Dokploy writes from its Environment tab.
Don't copy that file anywhere.

- **psql as the superuser** (operator only; inside the container, no password over the network):
  `dc exec postgres psql -U postgres -d enduva`.
- **Who connects as what:** the API as `enduva_api_login`, the worker as `enduva_worker_login`, `db-migrate` as
  `postgres` (bootstrap) and `enduva_migrator` (migrations), `db-backup` as `enduva_backup`, the catalog sync as
  `food_catalog_app`. Their passwords are the Dokploy variables in [deploy.md](deploy.md#dokploy-compose-service).
  `db-migrate` sets them on every deploy, so changing one in Dokploy and redeploying rotates it.

## Backups

The `db-backup` service dumps the database nightly at 02:30 UTC as `enduva_backup`, which reads everything and writes
nothing:

- `enduva-<UTC time>.dump`: `pg_dump --format=custom` of the whole database (schemas `app`, `catalog`, `privacy_log`,
  `pgboss`, `enduva_migrations`), one consistent snapshot, so the data and the privacy log restore to the same point;
- `roles-<UTC time>.sql`: `pg_dumpall --roles-only --no-role-passwords` (`db-migrate` sets the passwords again).

Both stay **14 days** on the `db-backups` volume. Each run logs `backup enduva-<time>.dump written`, or
`backup FAILED`; check the log after the first night and whenever something looks wrong:
`dc logs --since 24h db-backup`.

- **A backup now** (before a risky change): `dc run --rm -e BACKUP_ONCE=1 db-backup`.
- **List the backups:** `dc run --rm --no-deps --entrypoint ls db-backup -l /backups`.

**Not yet covered (G1.4, #32):** the dumps are not encrypted and not copied off the host, so a lost host loses them
with the database. Until G1 the data is synthetic (plus the owner's own Hevy data, which Hevy still holds). The `age`
encryption, the off-host target and the copy of the Storage buckets are G1 prerequisites, decided with G1.4.

## Restore

A restore rolls the database back, including the privacy log. What must survive it (account deletions, revoked
sessions) lives in Supabase Auth, and the replay re-applies it
([ADR-0010 → Restores](../adr/0010-self-hosted-postgres.md#restores-and-the-rollback-boundary)). Run every step in
order; don't start the API or the worker before step 7 succeeds.

1. **Maintenance mode.** Stop everything that writes, and note the time:
   `dc stop api worker db-backup`. `web` and `landing` may keep running; every API call fails until step 8.
2. **Keep the broken data** if it may matter later (otherwise skip): copy the volume aside,
   `docker run --rm -v <project>_postgres-data:/from:ro -v <project>_postgres-data-broken:/to --entrypoint cp
   postgres:18.7-trixie -a /from/. /to/`.
3. **Fresh volume.** `dc stop postgres && dc rm -f postgres && docker volume rm <project>_postgres-data`, then
   `dc up -d --wait postgres`. It starts with an empty database `enduva`.
4. **Roles, then the dump.** Pick the newest good pair from the list above, then:

   ```sh
   read -rs PGPASSWORD; export PGPASSWORD   # the value of POSTGRES_PASSWORD
   dc run --rm --no-deps --entrypoint psql -e PGUSER=postgres -e PGPASSWORD db-backup -q -f /backups/roles-<time>.sql
   dc run --rm --no-deps --entrypoint pg_restore -e PGUSER=postgres -e PGPASSWORD db-backup \
     --dbname=enduva --exit-on-error --single-transaction /backups/enduva-<time>.dump
   ```

   The roles file reports `role "postgres" already exists`; nothing else may fail.
5. **`db-migrate`:** `dc up db-migrate`. It sets the login passwords and grants and checks the restored history
   against the deployed receipt's gate; it applies only files newer than the dump. It must end with
   `database migrated`.

   If it refuses with `The database is behind the receipt's baseline`, the dump predates a migration deployed since:
   the deployed receipt was verified against a later history, so it doesn't cover this one. Verify the deployed release
   again against the restored history, then migrate under that receipt's gate. API and worker stay stopped.

   ```sh
   # On the host: the restored history.
   dc exec -T postgres psql -U postgres -d enduva -tAc "select coalesce(json_agg(json_build_object(
     'version', version, 'sha256', sha256) order by version), '[]') from enduva_migrations.applied" >restored-ledger.json
   ```

   Then, on a machine set up like the CI verifier (Docker, `supabase start`, an empty local application database,
   `docker login ghcr.io` with `read:packages`), in a checkout. First find the deployed release: on the host,
   `dc config --images` lists the running images with their `@sha256:` digests. Take the successful `images` run on
   main whose `deploy` job ran and whose `production-receipt` has exactly these digests. The newest successful run
   isn't enough: a run can publish a receipt and skip the deploy when a newer main head exists.

   ```sh
   # Save as a script and run it with `bash`: any failure stops it before gate.json exists.
   set -euo pipefail
   rm -f gate.json gate.json.tmp   # never reuse a gate from an earlier attempt
   gh run download <run id> -n production-receipt     # receipt.json
   SHA="$(jq -r .sha receipt.json)"; git checkout "$SHA"; jq .digests receipt.json >digests.json
   # Compare digests.json with the host's `dc config --images` before going on.
   # The isolated verifier, exactly as the pipeline runs it, with the restored history as the baseline.
   SHA="$SHA" DIGESTS=digests.json BASELINE=restored-ledger.json RECEIPT=restore-receipt.json \
     deploy/scripts/verify-candidate.sh
   node tools/receipt-gate.mjs --receipt restore-receipt.json --sha "$SHA" --digests digests.json
   # The gate comes from the checked receipt, as deploy/scripts/deploy.sh renders it.
   jq -ce '{baseline: .baseline, migrations: .migrations} | select((.baseline | type) == "array"
     and (.migrations | type) == "object" and (.migrations | length) > 0)' restore-receipt.json >gate.json.tmp
   mv gate.json.tmp gate.json
   ```

   If any command fails, stop: there is no `gate.json`, and `db-migrate` must not run. Never run it with an empty
   `DB_MIGRATION_GATE`.

   On the host, delete any `gate.json` from an earlier attempt, copy the new one over and run, in one line so an empty
   or missing gate stops it:

   ```sh
   gate="$(jq -ce . gate.json)" && [ -n "$gate" ] && dc run --rm -e DB_MIGRATION_GATE="$gate" db-migrate
   ```

   It applies the newer files under the new receipt's gate and must end with `database migrated`. Keep
   `restore-receipt.json` with the incident's notes. The next deploy reads the history from the API as usual.
6. **Storage.** Where objects were lost, restore the buckets from their copies (G1.4; until then there are none).
7. **Issued-at cutoff and replay.**

   ```sh
   dc exec postgres psql -U postgres -d enduva -c \
     "insert into app.auth_cutoff (issued_after) values (now())
        on conflict (singleton) do update set issued_after = excluded.issued_after"
   dc run --rm --no-deps \
     -e API_DATABASE_URL="postgresql://enduva_api_login:<DB_API_PASSWORD>@postgres:5432/enduva" \
     -e WORKER_DATABASE_URL="postgresql://enduva_worker_login:<DB_WORKER_PASSWORD>@postgres:5432/enduva" \
     worker --enable-source-maps dist/privacy-replay.js
   ```

   The cutoff makes the API refuse every access token issued before the restore, so a session revoked after the
   backup can't come back; clients sign in again. The replay reconciles deletions and revoked sessions from Auth,
   then applies the whole privacy log ([apps/api README → Privacy-log replay](../../apps/api/README.md)). Exit code
   **0**: go on. **1**: fix the cause (Auth or Storage down, …) and run it again. **2**: deletions are still pending;
   stay in maintenance mode and run it again. If it reports that the mass-deletion guard held back deletions, check
   that it points at the right Supabase project, then confirm with
   `dc run --rm --no-deps worker --enable-source-maps dist/account-admin.js reconcile --confirm-count <n>`.
   Pass the passwords without leaving them in the shell history (e.g. `read -rs`, then `"$VAR"`).
8. **Verify and start.** `select count(*) from privacy_log.events;` and a spot check of the newest rows look right,
   then `dc up -d api worker db-backup`. `GET /v1/health/ready` answers `ok`; sign in on the iPhone and the web.
   Take a backup now (above).
9. Write down in the incident's issue: the dump used, the time of the cutoff, the replay's summary.

The cutoff row stays; a later restore overwrites it. It only refuses tokens older than itself, which expire within an
hour.

**Drills never touch production.** A drill (G1.4) restores into a scratch stack against the local Supabase stack or a
separate Supabase project, with its own keys, buckets and synthetic users. The production `SUPABASE_SECRET_KEY` is
never set in a drill.

## Admins

The admin area (`/admin` in the web app, [ADR-0012](../adr/0012-admin-area-and-ai-kill-switch.md)) is open to profiles
with `role = 'admin'`. No endpoint or migration grants the role; the owner sets it once per environment, after signing
in once (the first request creates the profile). Find the user ID in the Supabase dashboard (Authentication → Users),
then, with psql as the superuser (see Access):

```sql
update app.profiles set role = 'admin' where user_id = '<user-id>';  -- expect: UPDATE 1
```

`role = 'user'` takes it away again; both apply to the next request. The table forces row-level security, which the
superuser bypasses; the runtime roles can't write `role`.

**AI emergency stop:** in `/admin`, *Switch AI off* sets the `ai_kill_switch` flag. From its commit on, every AI call
is refused at the egress gate: requests answer `ai_unavailable`, queued jobs are dropped, and nothing reaches the
provider. *Switch AI on again* ends it. Each switch is in the audit log. If the web app is down, the same flag by psql
(no audit entry, so note it in the incident):

```sql
insert into app.feature_flags (key, enabled) values ('ai_kill_switch', true)
  on conflict (key) do update set enabled = excluded.enabled, updated_at = now();
```

## Food catalog

The catalog (`catalog` schema, BLS and Open Food Facts) lives in the same database. The sync
([packages/db README → Scheduled DACH catalog sync](../../packages/db/README.md#scheduled-dach-catalog-sync)) runs on the
host as `food_catalog_app` through the loopback port; its **first run** loads BLS and the full DACH subset of OFF.

1. On the host, a checkout of `main` at `/opt/enduva` with Node 24 and `pnpm install --frozen-lockfile`.
2. `/etc/enduva/catalog.env`, mode `0600`, owner `enduva`, holding one line:
   `CATALOG_DATABASE_URL=postgresql://food_catalog_app:<FOOD_CATALOG_APP_PASSWORD>@127.0.0.1:5433/enduva`
   (the port is `POSTGRES_HOST_PORT`).
3. The first load, by hand (it downloads several GB and takes a while):
   `cd /opt/enduva && node --env-file=/etc/enduva/catalog.env packages/db/scripts/sync-catalog.mjs`.
4. Install [`deploy/cron/enduva-catalog`](../../deploy/cron/enduva-catalog) as `/etc/cron.d/enduva-catalog` for the
   daily run at 04:00 host time. Check its output (`journalctl -u cron` or the mail cron sends) after the first night.

A restore brings the catalog back with the dump; the next sync run catches up on the deltas it missed.
