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
security`, an `own_rows` policy on `user_id = (select app.current_user_id())` for `enduva_api, enduva_worker`, and
explicit, column-level grants. INSERT grants list only the columns a caller supplies, so `id`, `version` and
timestamps always start at their defaults. Nothing in `app` is ever granted to `anon`, `authenticated` or
`service_role`. Create functions between `set role enduva_owner;` and `reset role;`, so they get enduva_owner's
default privileges (no EXECUTE for PUBLIC), and still `revoke all … from public` on each.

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
BLS_DATABASE_URL='<direct connection string of the migration role>' node packages/db/scripts/import-bls.mjs --apply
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
