# @enduva/db

Drizzle schema, the database client and the transaction-local identity helpers. Roles, grants and row-level
security are hand-written SQL in [`supabase/migrations`](../../supabase/migrations); the reasoning is in
[ADR-0002](../../docs/adr/0002-db-access-and-rls.md).

## Local database

Needs Docker and the Supabase CLI (v3). Everything runs locally: these scripts never link to or touch a hosted
Supabase project.

```sh
pnpm --filter @enduva/db db:start   # creates supabase/signing_keys.json (ES256, gitignored) once, then `supabase start`
pnpm --filter @enduva/db db:reset   # drops the local database, applies supabase/migrations, runs supabase/seed.sql
pnpm --filter @enduva/db db:stop
```

| What | Local value |
| --- | --- |
| Direct Postgres | `127.0.0.1:54322` |
| Supavisor (transaction mode) | `127.0.0.1:54329`, user name `<role>.pooler-dev` |
| API login | `enduva_api_login` / `enduva-local-api` (set by `seed.sql`) |
| Worker login | `enduva_worker_login` / `enduva-local-worker` (set by `seed.sql`) |
| Synthetic users | `athlete.a@example.com` / `enduva-local-a`, `athlete.b@example.com` / `enduva-local-b` (full accounts); `athlete.c@…` / `enduva-local-c` (no profile yet), `athlete.d@…` / `enduva-local-d` (profile only) |

These passwords are local development values, like the CLI's own `postgres`/`postgres`. Hosted environments set
their own out of band (task 0.12b); migrations never contain a password.

Auth signs access tokens with the local ES256 key, and its JWKS is at
`http://127.0.0.1:54321/auth/v1/.well-known/jwks.json`, so the API's JWKS verification works locally as it does on
hosted projects.

## Tests

```sh
pnpm --filter @enduva/db test               # unit tests, no database
pnpm --filter @enduva/db test:integration   # against the running local stack, after db:reset
```

The integration suite reads URLs and keys from `supabase status`. It covers the cross-tenant matrix (every
account table, API and worker role, through Supavisor and directly), the account rules (one-way revocation,
operator-only `role`), escape attempts, the role and grant catalog,
and the Data API and JWKS path ([ADR-0002 → Tests](../../docs/adr/0002-db-access-and-rls.md#tests)). Every write is
rolled back, so the seed stays intact.

## Migration flow

All migrations live in [`supabase/migrations`](../../supabase/migrations) and are applied by the Supabase CLI:
`supabase db reset` locally, `supabase db push` in deploys (0.12). drizzle-kit only **generates** SQL. Never run
`drizzle-kit push` or `drizzle-kit migrate`.

1. **Tables:** change the schema in [`src/schema`](src/schema), then run `pnpm --filter @enduva/db db:generate --name=<what>`.
   drizzle-kit diffs the schema against its last snapshot (`supabase/migrations/meta`) and writes
   `<timestamp>_<what>.sql` (`migrations.prefix: 'supabase'`, so the CLI's naming).
2. **Roles, grants, RLS policies, functions, triggers:** hand-written SQL. Create the file with
   `pnpm --filter @enduva/db db:custom --name=<what>` so it takes its place in drizzle-kit's journal and the next
   generated migration sorts after it, then write the SQL.
3. Run `pnpm --filter @enduva/db db:reset` and the integration suite.
4. Commit the SQL **and** `supabase/migrations/meta`. Never edit a migration that has been merged; add a new one.

Every new table in `app` needs, in a hand-written migration: `owner to enduva_owner`, `enable` + `force row level
security`, an `own_rows` policy on `user_id = (select app.current_user_id())` for the runtime roles that access it
(include `enduva_worker` only when a background job or data export reads or writes the table), and explicit,
column-level grants. INSERT grants list only the columns a caller supplies, so `id`, `version` and timestamps always
start at their defaults. Nothing in `app` is ever granted to `anon`, `authenticated` or `service_role`. Create
functions between `set role enduva_owner;` and `reset role;`, so they get enduva_owner's default privileges (no EXECUTE
for PUBLIC), and still `revoke all … from public` on each.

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

`pnpm --filter @enduva/db db:generate` printing "No schema changes" means the schema and the migrations agree.

## Exercise library seed

The global exercise library (`app.exercises` with `owner_user_id` null, task 2.1) is seeded by a generated
migration, so every environment gets it through the normal migration flow. Source: free-exercise-db
(Unlicense) at a pinned commit and SHA-256; German names are our own, in
[`seed/free-exercise-db.de.json`](seed/free-exercise-db.de.json).

```sh
pnpm --filter @enduva/db db:custom --name=exercise_library_update   # a new, empty migration
node packages/db/scripts/import-exercises.mjs supabase/migrations/<that file>.sql
```

The script refuses a download whose hash differs and any exercise without a German name. Its SQL upserts by `slug`,
so a newer dataset version (bump `COMMIT` and `SHA256` in the script) becomes a new migration; never edit a merged one.

## Dedicated food catalog

The local Compose and Dokploy stacks keep BLS and OFF in their own Postgres, on a private network with a persistent
`food-catalog-data` volume. The one-shot `food-catalog-migrate` service applies the catalog SQL from
`supabase/migrations` before the API and worker start. Add new catalog migrations to the provisioner's list in
[`apps/api/src/foods/provision.ts`](../../apps/api/src/foods/provision.ts) so both databases use the same schema.
With no `FOOD_CATALOG_DATABASE_URL`, API and worker processes use the catalog in `DATABASE_URL`, including
`pnpm dev` and the Supabase fixtures.

Run imports against the dedicated catalog's bootstrap role `food_catalog` when using Compose. It can import both
datasets. The runtime role `food_catalog_app` has read access and can cache barcode lookups through
`app.off_upsert_products()`. To import without publishing a database port, generate the SQL locally with each
importer's `--out` option and stream it into Postgres on the Compose host (see the
[deploy runbook](../../docs/runbooks/deploy.md#food-catalog)).

## BLS food dataset

The BLS 4.0 food dataset (`app.bls_*`, task 3.1) is the Bundeslebensmittelschlüssel of the Max Rubner-Institut,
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
BLS_DATABASE_URL='<direct connection string of the catalog owner or Supabase migration role>' node packages/db/scripts/import-bls.mjs --apply
# or write the SQL and apply it with psql -v ON_ERROR_STOP=1 -f bls.sql:
node packages/db/scripts/import-bls.mjs --out bls.sql
```

Locally, `db:reset` loads 14 real BLS foods from [`test/fixtures/bls/BLS_4_0_fixture.xlsx`](test/fixtures/bls)
(the full release header, cut from the release) via the generated seed `supabase/seeds/bls-fixture.sql`. After
changing the script or the fixture, regenerate it; a unit test fails while it is stale:

```sh
node packages/db/scripts/import-bls.mjs --unpinned --source packages/db/test/fixtures/bls/BLS_4_0_fixture.xlsx \
  --out supabase/seeds/bls-fixture.sql
```

What we change (CC BY 4.0 asks to indicate changes; the data-sources page, G1.2, repeats it): only the component
values are kept, not their origin and reference columns; traces (`TR`) and values below a detection or
quantification limit become 0 with a qualifier; English search aliases are added (e.g. "Whole grain bread" for
"Wholemeal bread"); typical servings are ours ([`seed/bls/servings.json`](seed/bls/servings.json)).

## Open Food Facts dataset

The Open Food Facts dataset (`app.off_*`, task 3.2) holds packaged products by barcode from
[Open Food Facts](https://world.openfoodfacts.org) ("© Open Food Facts contributors", database under
[ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/), contents under
[DbCL 1.0](https://opendatacommons.org/licenses/dbcl/1-0/)). It is filled two ways, both through
`app.off_write()`, so OFF data is normalised the same way everywhere (the function's migration,
`…_open_food_facts_security.sql`, documents every change we make; it and this script are the method of our
alterations that the data-sources page offers under ODbL 4.6). Neither replaces a product with an older version
(`last_modified_t`):

- **Barcode lookup** (API, task 3.2): a barcode the dataset doesn't have, or has for more than 30 days, is fetched from
  the OFF API and cached.
- **DACH import** (optional, this script): [`scripts/import-off.mjs`](scripts/import-off.mjs) streams the OFF JSONL
  dump (~14 GB gzipped, millions of products) and keeps the products sold in Germany, Austria or Switzerland with a
  valid energy value and the three macros per 100 g/ml, the most scanned first, up to `--limit`. It writes them with
  `app.off_import_products()` and, in the same transaction, drops the products of earlier imports it no longer keeps
  from the subset, so it never exceeds `--limit`: it deletes them, unless a barcode lookup fetched them
  (`looked_up_at`), which stay cached and only lose their `imported_at`. With `--delta` it reads a
  daily delta file instead and upserts eligible products without pruning. It
  fails on a corrupt or truncated download (gzip checks every member), on more than 1 in 10,000 malformed lines, or
  on a `--sha256` mismatch, and only then writes.

The default is every eligible DACH barcode. Pass `--limit <n>` only when
importing into a space-constrained Supabase project. The dry run prints an approximate dataset size. Budget room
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
export OFF_DATABASE_URL='<direct connection string of the catalog owner or Supabase migration role>'
node packages/db/scripts/import-off.mjs --source openfoodfacts-products.jsonl.gz --sha256 <hex> --apply
node packages/db/scripts/import-off.mjs --delta --source openfoodfacts_products_<from>_<to>.json.gz --sha256 <hex> --apply
```

Locally, `db:reset` loads 12 real OFF products from [`test/fixtures/off/products.jsonl`](test/fixtures/off) via the
generated seed `supabase/seeds/off-fixture.sql`. After changing the script or the fixture, regenerate it; a unit test
fails while it is stale:

```sh
node packages/db/scripts/import-off.mjs --source packages/db/test/fixtures/off/products.jsonl \
  --out supabase/seeds/off-fixture.sql
```

## Querying

```ts
import { createDatabase, profiles, withUserTx } from '@enduva/db';

const db = createDatabase({ connectionString: process.env.DATABASE_URL! }); // transaction pooler URL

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
- Don't call `.prepare('name')` on Drizzle queries: named prepared statements are what a transaction pooler can't
  be relied on to keep (ADR-0002).

### Scheduled DACH catalog sync

On a runner with access to the private food catalog, install the checkout with frozen dependencies at
`/opt/enduva` and Node 24. Ensure the `enduva` user can read a private `/etc/enduva/catalog.env` containing
only `FOOD_CATALOG_OWNER_URL` for that catalog. After provisioning, install
[`deploy/cron/enduva-catalog`](../../deploy/cron/enduva-catalog) in `/etc/cron.d` as root (0644).
Use the same command manually for initial loading. Keep cron output monitored for failures.

At 04:00 host time the job reads the [OFF index](https://static.openfoodfacts.org/data/delta/index.txt).
It applies missing files oldest first, committing each file and its cursor together. A session advisory lock
prevents overlapping runs. First run, a gap and a new UTC month trigger a pinned BLS refresh and full DACH
reconciliation. A snapshot has no reliable cursor, so the job replays all retained delta windows after it. The job trusts the official HTTPS feeds, verifies gzip integrity and logs each OFF SHA-256
for auditing. It streams batches of 1,000 products in one transaction per file. A full snapshot must retain
at least 10,000 imported products and 80% of the resulting union with the old set, or it rolls back.
Check source coverage before retrying a rejected snapshot. Deltas cannot report deletions. Only full runs
prune missing products, preserving barcode lookups. Search reads the local database throughout.
