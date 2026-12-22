# @enduva/db

Drizzle schema, the database client, the transaction-local identity helpers and the migration runner. All application
data is in one Postgres ([ADR-0010](../../docs/adr/0010-self-hosted-postgres.md)); Supabase provides only Auth and
Storage. The SQL is in [`db/`](../../db):

| Path | Content |
| --- | --- |
| [`db/bootstrap.sql`](../../db/bootstrap.sql) | Roles, memberships, login passwords (from the environment), schemas, extensions. Idempotent, run before every migration run. |
| [`db/migrations`](../../db/migrations) | Tables, row-level security, grants, functions, triggers. |
| [`db/seed.sql`](../../db/seed.sql), [`db/seeds`](../../db/seeds) | Local synthetic data and catalog fixtures. |
| [`db/compose.yaml`](../../db/compose.yaml) | The local Postgres container. |

Schemas: `app` (user data), `catalog` (BLS and Open Food Facts), `privacy_log` (append-only privacy events), `pgboss` (job
queue). The access model is in [ADR-0002](../../docs/adr/0002-db-access-and-rls.md), the roles in ADR-0010.

## Local database

Needs Docker and, for Auth and Storage, the Supabase CLI (v3). Everything runs locally: these scripts never link to or
touch a hosted project.

```sh
pnpm --filter @enduva/db db:start       # Postgres (migrated, seeded when new), `supabase start`, the Storage buckets
pnpm --filter @enduva/db db:postgres    # only Postgres, enough for this package's tests
pnpm --filter @enduva/db db:reset       # drops the application database, migrates and seeds it again
pnpm --filter @enduva/db db:reset:auth  # resets Auth and Storage to the seeded users and empty buckets
pnpm --filter @enduva/db db:migrate     # applies missing migrations, keeps the data
pnpm --filter @enduva/db db:stop        # stops both, keeps the data
```

| What | Local value |
| --- | --- |
| Postgres | `127.0.0.1:54340`, database `enduva` (`ENDUVA_DB_PORT` overrides the port) |
| API login | `enduva_api_login` / `enduva-local-api` |
| Worker login | `enduva_worker_login` / `enduva-local-worker` |
| Catalog imports | `food_catalog_app` / `enduva-local-catalog` |
| Superuser | `postgres` / `enduva-local-postgres` |
| Synthetic users | `athlete.a@example.com` / `enduva-local-a`, `athlete.b@example.com` / `enduva-local-b` (full accounts); `athlete.c@…` / `enduva-local-c` (no profile yet), `athlete.d@…` / `enduva-local-d` (profile only) |

These passwords are local development values. Hosted environments pass theirs to the runner as environment variables; no
SQL file contains one. Login passwords are printable ASCII; the runner sends only their SCRAM-SHA-256 verifiers.

All checkouts on a machine share this database and the Supabase stack. For a database of its own, a checkout sets
`ENDUVA_DB_PORT` and `COMPOSE_PROJECT_NAME` in the shell; the scripts and all test suites follow the port.

Auth signs access tokens with the local ES256 key (`supabase/signing_keys.json`, created once, gitignored), and its JWKS
is at `http://127.0.0.1:54321/auth/v1/.well-known/jwks.json`, so the API's JWKS verification works locally as it does on
hosted projects. The Storage buckets come from [`tools/storage-buckets.mjs`](../../tools/storage-buckets.mjs).

## Tests

```sh
pnpm --filter @enduva/db test               # unit tests, no database
pnpm --filter @enduva/db test:integration   # against the running local database, after db:reset
pnpm --filter @enduva/db db:check           # the Drizzle schema has no change without a migration
```

The integration suite covers the cross-tenant matrix (every account table, API and worker role), the account rules
(one-way revocation, operator-only `role`), escape attempts, the role, ownership and grant catalog, the migration runner,
and that the migrated tables equal what the Drizzle schema describes
([ADR-0002 → Tests](../../docs/adr/0002-db-access-and-rls.md#tests)). Every write is rolled back or removed, so the seed
stays intact.

## Migration flow

[`src/migrate.ts`](src/migrate.ts) applies the SQL: locally through `db:migrate` and `db:reset`, in deploys from the API
image as the one-shot `db-migrate` container. Under one advisory lock it runs `db/bootstrap.sql` as the superuser, then,
as `enduva_migrator`, every file of `db/migrations` that the ledger `enduva_migrations.applied` doesn't list, each in one
transaction with its ledger row. It refuses an applied file that changed or went away, and a new file older than an
applied one: rename it to a current timestamp. A file may not control the transaction (`BEGIN`, `COMMIT`, `END`,
`ROLLBACK`, `ABORT`, `SAVEPOINT`, `RELEASE`, `PREPARE`, `START`) or use a `BEGIN ATOMIC` body (use a dollar-quoted one);
the runner refuses it before running anything, and at run time a deferred check on the ledger row and a transaction ID
check after each statement roll back a file that ends the transaction anyway. drizzle-kit only **generates** SQL. Never run `drizzle-kit push` or
`drizzle-kit migrate`.

1. **Tables:** change the schema in [`src/schema`](src/schema), then run `pnpm --filter @enduva/db db:generate --name=<what>`.
   drizzle-kit diffs the schema against its last snapshot (`db/migrations/meta`) and writes `<timestamp>_<what>.sql`.
   "No schema changes" means the schema and the migrations agree.
2. **RLS policies, grants, functions, triggers:** hand-written SQL, below the generated statements or in a file of its own:
   `pnpm --filter @enduva/db db:new <what>`.
3. **Roles, memberships, schemas:** `db/bootstrap.sql`, never a migration. `test/integration/catalog.test.ts` pins them.
4. Run `pnpm --filter @enduva/db db:reset` and the integration suite.
5. Commit the SQL **and** `db/migrations/meta`. Never edit a migration that has been merged; add a new one.

### Writing a migration

Every file starts as `enduva_owner`, which owns `app` and `pgboss`. For another owner's objects, switch and switch back:

```sql
set role catalog_owner;      -- tables and functions in `catalog`
set role privacy_log_owner;  -- the privacy log
set role enduva_definer;     -- a SECURITY DEFINER function in `app` that acts across users
set role enduva_owner;
```

- Every new table in `app` needs `enable` + `force row level security`, an `own_rows` policy on
  `user_id = (select app.current_user_id())` for the runtime roles that access it (include `enduva_worker` only when a
  background job or data export reads or writes the table), and explicit, column-level grants. INSERT grants list only
  the columns a caller supplies, so `id`, `version` and timestamps always start at their defaults.
- A function that acts across users belongs to `enduva_definer`, which has BYPASSRLS and no table privileges of its own:
  grant it what the function needs (as `enduva_owner`), next to the function. Set `search_path = pg_catalog, pg_temp`,
  schema-qualify every name, `revoke all … from public`, and grant EXECUTE to the role that calls it.
- Forced RLS binds the owner too, so a data migration sees no rows: wrap it in `alter table … no force row level
  security;` and `alter table … force row level security;` in the same file.

### Synced tables

Entities that iPhone and Watch sync offline ([ADR-0004](../../docs/adr/0004-sync-protocol.md)) need, on top of the
rules above:

- Columns `id uuid` primary key (client-generated, no default), `user_id` referencing `app.profiles` with `on delete
  cascade`, `version bigint not null default 1`, `change_seq bigint not null` (no default), `deleted_at timestamptz`,
  `created_at` and `updated_at`.
- An index on `(user_id, change_seq, id)` for the pull, and one on `deleted_at` (partial, `where deleted_at is not
  null`) for the purge.
- `create trigger sync_stamp before insert or update on … for each row execute function app.sync_stamp()`. It sets
  `version`, `change_seq` and the timestamps; no runtime role gets a grant on them, nor on updating `id`/`user_id`.
- The purge policies: `worker_purge_scan` (select for `enduva_worker` with no identity, `deleted_at <
  app.sync_retention_cutoff()`) and the **restrictive** `delete_expired_only` (delete for `enduva_worker`, same
  condition), plus `grant select, delete … to enduva_worker`. The API never deletes: a delete sets `deleted_at`.
- Register the entity key: `insert into app.sync_entities (name) values ('<entity>')`, so the delivery log may name it.
- Writers other than the push endpoint call `select app.sync_begin()` before their first write, so all writers of a
  user lock in the same order. It is the only writer of the sequence; nothing else may touch `app.sync_state`.

The sync suite ([`test/integration/sync.test.ts`](test/integration/sync.test.ts)) checks this for every table with a
`change_seq` column. [`test/fixtures/sync-test-entity.sql`](test/fixtures/sync-test-entity.sql) is a complete
example; it is test-only and lives outside the migrations.

## Exercise library seed

The global exercise library (`app.exercises` with `owner_user_id` null, task 2.1) is seeded by a generated
migration, so every environment gets it through the normal migration flow. Source: free-exercise-db
(Unlicense) at a pinned commit and SHA-256; German names are our own, in
[`seed/free-exercise-db.de.json`](seed/free-exercise-db.de.json).

```sh
pnpm --filter @enduva/db db:new exercise_library_update   # a new, empty migration
node packages/db/scripts/import-exercises.mjs db/migrations/<that file>.sql
```

The script refuses a download whose hash differs and any exercise without a German name. Its SQL upserts by `slug`,
so a newer dataset version (bump `COMMIT` and `SHA256` in the script) becomes a new migration; never edit a merged one.

## Food catalog

BLS and OFF are in the schema `catalog`, owned by `catalog_owner`. The API and the worker read it in their normal
transactions; the API caches barcode lookups through `catalog.off_upsert_products()`. The importers below run as
`food_catalog_app`, whose privileges end at this schema. To import without a direct connection, write the SQL with each
importer's `--out` option and stream it into `psql` on the host.

## BLS food dataset

The BLS 4.0 food dataset (`catalog.bls_*`, task 3.1) is the Bundeslebensmittelschlüssel of the Max Rubner-Institut,
published at [blsdb.de](https://blsdb.de) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
("Bundeslebensmittelschlüssel (BLS) 4.0, Max Rubner-Institut"). It has 7,140 foods with up to 138 components and
is too large for a migration (about 12 MB of SQL), so migrations only create the tables and
[`scripts/import-bls.mjs`](scripts/import-bls.mjs) fills them. The script downloads the pinned release ZIP (or reads
`--source <zip|xlsx>`), refuses a data file whose SHA-256 differs, and upserts by BLS code. Running it again leaves
the catalog contents as they are (it only refreshes `bls_foods.imported_at` and rewrites identical translations and
servings); a complete release also deletes foods it no longer contains. `--unpinned` (fixtures) works only with
`--out`; `--apply` refuses it.

```sh
# Operator, once per environment and after a new BLS release (bump XLSX_SHA256 in the script):
BLS_DATABASE_URL='<connection string of food_catalog_app>' node packages/db/scripts/import-bls.mjs --apply
# or write the SQL and apply it with psql -v ON_ERROR_STOP=1 -f bls.sql:
node packages/db/scripts/import-bls.mjs --out bls.sql
```

Locally, `db:reset` loads 14 real BLS foods from [`test/fixtures/bls/BLS_4_0_fixture.xlsx`](test/fixtures/bls)
(the full release header, cut from the release) via the generated seed `db/seeds/bls-fixture.sql`. After
changing the script or the fixture, regenerate it; a unit test fails while it is stale:

```sh
node packages/db/scripts/import-bls.mjs --unpinned --source packages/db/test/fixtures/bls/BLS_4_0_fixture.xlsx \
  --out db/seeds/bls-fixture.sql
```

What we change (CC BY 4.0 asks to indicate changes; the data-sources page, G1.2, repeats it): only the component
values are kept, not their origin and reference columns; traces (`TR`) and values below a detection or
quantification limit become 0 with a qualifier; English search aliases are added (e.g. "Whole grain bread" for
"Wholemeal bread"); typical servings are ours ([`seed/bls/servings.json`](seed/bls/servings.json)).

## Open Food Facts dataset

The Open Food Facts dataset (`catalog.off_*`, task 3.2) holds packaged products by barcode from
[Open Food Facts](https://world.openfoodfacts.org) ("© Open Food Facts contributors", database under
[ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/), contents under
[DbCL 1.0](https://opendatacommons.org/licenses/dbcl/1-0/)). It is filled two ways, both through
`catalog.off_write()`, so OFF data is normalised the same way everywhere (the function's migration,
`…_baseline_catalog.sql`, documents every change we make; it and this script are the method of our
alterations that the data-sources page offers under ODbL 4.6). Neither replaces a product with an older version
(`last_modified_t`):

- **Barcode lookup** (API, task 3.2): a barcode the dataset doesn't have, or has for more than 30 days, is fetched from
  the OFF API and cached.
- **DACH import** (optional, this script): [`scripts/import-off.mjs`](scripts/import-off.mjs) streams the OFF JSONL
  dump (~14 GB gzipped, millions of products) and keeps the products sold in Germany, Austria or Switzerland with a
  valid energy value and the three macros per 100 g/ml, the most scanned first, up to `--limit`. It writes them with
  `catalog.off_import_products()` and, in the same transaction, drops the products of earlier imports it no longer keeps
  from the subset, so it never exceeds `--limit`: it deletes them, unless a barcode lookup fetched them
  (`looked_up_at`), which stay cached and only lose their `imported_at`. With `--delta` it reads a
  daily delta file instead and upserts eligible products without pruning. It
  fails on a corrupt or truncated download (gzip checks every member), on more than 1 in 10,000 malformed lines, or
  on a `--sha256` mismatch, and only then writes.

The default is every eligible DACH barcode. Pass `--limit <n>` only when importing where space is tight. The dry
run prints an approximate dataset size. Budget room
for the compact search index, temporary disk usage and WAL during full imports, which run in one transaction.

The operator runs it, never CI. `--apply` refuses to write without `--sha256`, the expected SHA-256 of the file as
downloaded, from a source the operator trusts:

- **Full import** (once per environment, and again whenever a delta is missing): use the OFF snapshot on
  [Hugging Face](https://huggingface.co/datasets/openfoodfacts/openfoodfacts-jsonl-export/blob/main/openfoodfacts-products.jsonl.gz),
  whose file page shows its SHA-256. Download it, check it with `shasum -a 256`, and import the local file.
- **Deltas** (daily): OFF publishes no digest for them. Download the files of
  [the delta index](https://static.openfoodfacts.org/data/delta/index.txt) once, pin each with `shasum -a 256`, and
  import the pinned local files. Apply them **oldest first** (the index lists the newest first), each file once after
  the last one applied. If one is missing from the index (a gap), run a full import instead. Replaying a file is
  safe: an older version never replaces a newer one.

```sh
# Dry run (default): stream, filter and print what would be imported, with the SHA-256, writing nothing.
node packages/db/scripts/import-off.mjs --source openfoodfacts-products.jsonl.gz
# Full import, then each delta file oldest first.
export OFF_DATABASE_URL='<connection string of food_catalog_app>'
node packages/db/scripts/import-off.mjs --source openfoodfacts-products.jsonl.gz --sha256 <hex> --apply
node packages/db/scripts/import-off.mjs --delta --source openfoodfacts_products_<from>_<to>.json.gz --sha256 <hex> --apply
```

Locally, `db:reset` loads 12 real OFF products from [`test/fixtures/off/products.jsonl`](test/fixtures/off) via the
generated seed `db/seeds/off-fixture.sql`. After changing the script or the fixture, regenerate it; a unit test
fails while it is stale:

```sh
node packages/db/scripts/import-off.mjs --source packages/db/test/fixtures/off/products.jsonl \
  --out db/seeds/off-fixture.sql
```

## Querying

```ts
import { createDatabase, profiles, withUserTx } from '@enduva/db';

const db = createDatabase({ connectionString: process.env.DATABASE_URL! });

// `claims` must come from a token verified against the Supabase JWKS (0.8).
const mine = await withUserTx(db, claims, (tx) => tx.select().from(profiles));
```

- `withUserTx(db, claims, fn)` (API) and `withWorkerTx(db, userId, fn)` (jobs) open one transaction, set
  `request.jwt.claims` and the role **transaction-locally**, and run `fn` in it. Row-level security limits every
  query in `fn` to that user. Outside them, the login roles can't read any table.
- Both run on a client checked out for exactly the transaction (`leasedTransaction`): it always goes back to the
  pool, even if `BEGIN` fails, has an `error` listener for the whole lease, so a lost connection fails the
  transaction rather than the process, and is destroyed unless the transaction committed or rolled back cleanly.
  Drizzle's own pool transaction does neither.

### Scheduled DACH catalog sync

[`scripts/sync-catalog.mjs`](scripts/sync-catalog.mjs) keeps the OFF and BLS data current. It runs as
`food_catalog_app` with `CATALOG_DATABASE_URL` set to that login's connection string, on any host that reaches the
database. [`deploy/cron/enduva-catalog`](../../deploy/cron/enduva-catalog) is an example crontab entry; production runs it
from the Dokploy host through the database's loopback port ([database runbook](../../docs/runbooks/database.md#food-catalog)). Use the same command manually for initial loading, and
keep its output monitored for failures.

At 04:00 host time the job reads the [OFF index](https://static.openfoodfacts.org/data/delta/index.txt).
It applies missing files oldest first, committing each file and its cursor (`catalog.sync_state`) together. A
session advisory lock prevents overlapping runs. First run, a gap and a new UTC month trigger a pinned BLS refresh
and full DACH reconciliation. A snapshot has no reliable cursor, so the job replays all retained delta windows after
it. The job trusts the official HTTPS feeds, verifies gzip integrity and logs each OFF SHA-256 for auditing. It
streams batches of 1,000 products in one transaction per file. A full snapshot must retain at least 10,000 imported
products and 80% of the resulting union with the old set, or it rolls back. Check source coverage before retrying a
rejected snapshot. Deltas cannot report deletions. Only full runs prune missing products, preserving barcode lookups.
Search reads the local database throughout.
