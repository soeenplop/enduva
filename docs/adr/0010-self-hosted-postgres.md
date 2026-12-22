# ADR-0010: One self-hosted Postgres; Supabase for Auth and Storage only

- **Status:** Proposed (issue [#608](https://github.com/soeenplop/enduva/issues/608)). Becomes Accepted when the PR
  merges under the normal merge rules ([`AGENTS.md` → Merging](../../AGENTS.md#merging), W12).
- **Date:** 2026-12-13
- **Decisions affected:** T13, T25 ([`00-decisions.md`](../plan/00-decisions.md)); supersedes in part
  [ADR-0002](0002-db-access-and-rls.md) (Drizzle migration flow, roles, session check, pooler findings, Data API, CI)
  and [ADR-0007](0007-privacy-event-log.md) (separate database, instance binding, modes); amends
  [ADR-0005](0005-watch-device-session.md) (how a revoked Watch's session ends at Auth);
  [`02-architecture.md`](../plan/02-architecture.md), [`06-deployment.md`](../plan/06-deployment.md)

## Context

Owner decision of 2026-12-13 (issue #608): all application data moves into **one self-hosted PostgreSQL** in the
Enduva Dokploy stack. Supabase keeps **Auth** (sign-in, Google, Apple, magic link, captcha; the API keeps verifying
its access tokens) and **Storage** (meal photos, activity files, exports). The separate `food-catalog` and
`privacy-log` Postgres services fold into the one database as schemas, with least-privilege roles. There is no data
migration: production starts fresh, the owner re-creates the account and Hevy re-syncs.

Today the application database is the Supabase project's Postgres, and the schema is coupled to Supabase in four ways:

1. **`auth` schema.** Seven `SECURITY DEFINER` functions owned by the migration role read or write `auth.users`,
   `auth.sessions` or `auth.identities`, and `app.profiles.user_id` has a cascading foreign key to `auth.users`
   (list below).
2. **Supabase roles.** The migration role is Supabase's `postgres` (not a superuser, but `BYPASSRLS`), which also
   owns the cross-user `SECURITY DEFINER` functions; grants are revoked from `anon`, `authenticated` and
   `service_role`; Storage buckets are created by `insert into storage.buckets`.
3. **Tooling.** The Supabase CLI applies migrations (`supabase db reset`, `supabase db push` in
   `deploy/scripts/db-push.sh`), and the receipt gate reads `supabase_migrations.schema_migrations` over the internet.
   Local development, CI and the isolated candidate run the whole Supabase stack.
4. **Pooler.** The API reaches Postgres through Supavisor in transaction mode, the worker through the session pooler.

## Decision

### Target architecture

```mermaid
flowchart LR
  subgraph dokploy[Enduva Dokploy stack, internal network]
    api[api] --> pg[(postgres\nschemas app, catalog,\nprivacy_log, pgboss)]
    worker[worker] --> pg
    migrate[db-migrate\none-shot] --> pg
    backup[db-backup\nnightly] --> pg
  end
  api -- JWKS, GET /auth/v1/user,\nadmin API --> auth[Supabase Auth\ncloud]
  worker -- admin API --> auth
  api -- Storage API --> storage[Supabase Storage\ncloud]
  worker -- Storage API --> storage
  backup -- encrypted dumps,\nbucket copies --> offsite[(off-host\nbackup target)]
```

- **One service `postgres`** (`postgres:18.7-trixie`, the digest the stack already pins), one named volume, on the
  stack's internal network only: no published port, no domain. The API and the worker connect directly
  (`postgres:5432`), without TLS inside the network (the traffic never leaves the Docker host).
- **One database `enduva`** with four schemas:
  - `app`: all user data, as today.
  - `catalog`: the food catalog (BLS, Open Food Facts), today a copy in both `app` and the `food-catalog` database.
    It moves out of `app` once, in the rewritten history (see Migrations).
  - `privacy_log`: the append-only privacy event log (see Privacy log).
  - `pgboss`: the job queue, as today.
  Extensions (`pg_trgm`, `unaccent`) stay in schema `extensions`, so function bodies that name `extensions.unaccent`
  keep working.
- **No pooler.** Supavisor goes away. node-postgres pools in the API (default `max` 10) and the worker (pg-boss,
  `max` 5) stay well under `max_connections` (100). Identity stays **transaction-local** (`withUserTx`,
  `withWorkerTx`) exactly as in ADR-0002: it is what keeps a pooled connection from carrying one request's identity
  into the next, with or without an external pooler. Named prepared statements are still not used.
- **Supabase** keeps Auth and Storage. Its database still exists (Auth and Storage live in it) but holds no Enduva
  schema after the cleanup (Cutover). Storage buckets are created by the Auth bootstrap tool through the Storage API,
  not by migrations.

### Roles and grants on plain Postgres

There is no `supabase_admin`, no `auth` schema and no `anon`/`authenticated`/`service_role`. The model of ADR-0002
(runtime roles without `BYPASSRLS` that own nothing, `NOINHERIT` logins that can only `set local role`, forced RLS,
column-level grants) is unchanged. What changes is who owns and who migrates:

| Role | Login | Attributes | Purpose |
| --- | --- | --- | --- |
| `postgres` | yes | superuser (container bootstrap) | Used **only** by the bootstrap phase of `db-migrate`: creates and updates roles, sets login passwords, creates the database, schemas and extensions. Never used by the API, the worker, the backup or migrations |
| `enduva_migrator` | yes | no superuser, no `CREATEROLE`, no `BYPASSRLS` | Applies migrations. Member (`SET`, no `INHERIT`) of the four owner roles below; every migration statement runs under the owner it creates objects for (`set role`), as migrations already do for `enduva_owner` |
| `enduva_owner` | no | | Owns everything in `app` and `pgboss`, including the invoker functions and the `SECURITY DEFINER` functions that act only for the transaction's user under RLS (`app.sync_begin()` and friends), as today. RLS forced on its tables |
| `catalog_owner` | no | | Owns everything in `catalog`, including the Open Food Facts writer functions. The catalog has no per-user rows: its `write_dataset` policies admit every row for the owner, as today, so it needs no `BYPASSRLS` |
| `privacy_log_owner` | no | | Owns `privacy_log.events` and its append-only trigger |
| `enduva_definer` | no | `BYPASSRLS` | Owns the cross-user `SECURITY DEFINER` functions that `postgres` owns today (share lookup, link consume, activity-import submit, Hevy queueing, health-data purge, replay and due list). Owns no table; holds exactly the table privileges those functions need |
| `enduva_api`, `enduva_worker` | no | | Unchanged |
| `enduva_api_login`, `enduva_worker_login` | yes | `NOINHERIT` | Unchanged |
| `food_catalog_app` | yes | `NOINHERIT` | The catalog's runtime login (import jobs and catalog reads), as in the `food-catalog` database today: privileges in `catalog` only |
| `enduva_backup` | yes | `BYPASSRLS`, member of `pg_read_all_data` | Used **only** by `db-backup`. Read-only: no write privilege, no membership of any other role, and no role is a member of it |

- **Bootstrap is declarative and idempotent:** `db/bootstrap.sql` (run as `postgres` with the passwords as psql
  variables) creates missing roles, re-asserts their attributes and memberships (a superuser can, unlike Supabase's
  `postgres`), sets every login password from the environment on every run (so a rotation is a redeploy), creates the
  schemas with their owners and the extensions, revokes `CREATE` on `public` and `TEMPORARY` on the database from
  `PUBLIC`, and grants `USAGE` and `CREATE` on `app` and `catalog` to `enduva_definer` (so it can create and replace
  its own functions there). Migrations no longer create roles; existing `create role` statements move into bootstrap.
- **Definer functions are created by `enduva_definer`, never transferred.** A migration that adds or changes one runs
  `set role enduva_definer` and then `create or replace function`, so the owner that creates the function is the
  owner that replaces it on the next migration; no `alter function … owner to` and no temporary grants are needed.
  The table privileges it needs are granted by the owning role (`enduva_owner` or `catalog_owner`) in the same
  migration, next to the function. `EXECUTE` is granted per function to the runtime role that calls it, never to
  `PUBLIC`.
- **What the catalog test pins** (it runs after every migration in CI):
  - every table in `app` owned by `enduva_owner` with RLS forced and a policy (as today); every table in `catalog`
    owned by `catalog_owner`; `privacy_log.events` owned by `privacy_log_owner`;
  - every function owned by one of the four owner roles; `SECURITY DEFINER` functions owned by `enduva_definer` have
    `search_path = pg_catalog, pg_temp` and schema-qualified bodies (ADR-0002 rules); no `EXECUTE` for `PUBLIC`;
  - role attributes and memberships exactly as in the table: no runtime login (`enduva_api_login`,
    `enduva_worker_login`, `food_catalog_app`, `enduva_backup`) can `set role` to an owner role, `enduva_definer` or
    `enduva_backup`; `enduva_migrator` is the only member of the four owner roles (`SET`, no `INHERIT`), as intended;
  - no runtime role has `CREATE` on any schema or `TEMPORARY` on the database, so nothing can be placed on a definer
    function's search path; `enduva_definer` has `CREATE` only on `app` and `catalog`;
  - no privilege for any role outside the table above.
  The escape-attempt suite gains: a runtime login trying `set role enduva_definer`, `set role enduva_backup` and
  creating a temporary table or a function is denied.
- **Cross-schema grants:**
  - `catalog`: `USAGE` on the schema and `SELECT` on its tables for `enduva_api` and `enduva_worker` (rows through
    the `read_dataset` policies, as today); `USAGE`, `SELECT` and `EXECUTE` on the writer functions for
    `food_catalog_app`, and `EXECUTE` on `off_upsert_products` for `enduva_api`, as today's grants.
  - `privacy_log`: `USAGE` on the schema, `SELECT` and `INSERT` on the writer columns of `events` for `enduva_api`
    and `enduva_worker`; nothing else, for anyone.
  - `enduva_definer`: per-table privileges listed next to each function (for example `SELECT` on `activity_shares`,
    `activities`, `activity_streams`, `privacy_zones`, `profiles`, `account_deletions` and `consents` for the share
    lookup).
- **Backup reads past forced RLS without lending that power:** `enduva_backup` has `BYPASSRLS` and
  `pg_read_all_data`, which is what `pg_dump` needs to read forced-RLS tables (it sets `row_security = off`). It is a
  login of its own whose password only `db-backup` holds; no runtime role is a member of it, it is a member of no
  owner role and can write nothing. `pg_dumpall --roles-only --no-role-passwords` needs no more than that.
- The PostgREST and pg_graphql tests are dropped: nothing exposes the database over HTTP.

### Replacing the `auth` couplings

The building blocks:

- **Token claims.** The verified access token (JWKS, unchanged) gives `sub` and `session_id`. A token whose
  `session_id` is missing, not a UUID, or the nil UUID is refused with `401 unauthorized` before anything else.
- **`GET /auth/v1/user` with the request's own token.** Supabase Auth answers `403` when the token's `session_id`
  names a session that no longer exists (`session_not_found`), when the user is gone (`user_not_found`) or banned
  (`user_banned`), and otherwise returns the user, including its identities. It does **not** check a session's
  `not_after` as our SQL does today (see Session expiry). It needs no secret key.
- **Auth admin API** (secret key, API and worker only): `GET`/`PUT`/`DELETE /auth/v1/admin/users/{id}`, the user
  list, and `POST /auth/v1/admin/generate_link`, as account deletion and Watch sign-in already use. It has **no**
  endpoint to end one session by ID. A session ends at Auth through `POST /auth/v1/logout?scope=local` with a valid
  access token **of that session**.
- **Our own tables** for everything our API decides itself: `app.account_deletions` (exists), `app.devices.revoked_at`
  (exists) and a new `app.ended_sessions` (`session_id` primary key, `user_id`, `ended_at`; RLS `own_rows`; the API
  inserts, nobody updates or deletes; it goes with the account purge).

#### Session check (hot path)

`assertActiveAccount` keeps its responses exactly: `401 device_revoked` (wipe) for a revoked device or an account
with a deletion row, `401 unauthorized` otherwise, the existing `503` when a dependency is down. The order makes the
local outcome authoritative:

1. **Claims shape** (above): `401 unauthorized`.
2. **Local, uncached, first statement of the request transaction** (as today, so a revocation by our API is
   effective from its commit): device revoked or deletion row → `401 device_revoked`; session in
   `app.ended_sessions` → `401 unauthorized`. These answers never wait for Auth, so an Auth outage or an Auth denial
   can't mask the wipe signal. A refused revoked session also triggers its Auth-side logout (see Ending sessions).
   `app.auth_session_active()` keeps its name and is now this local check: a plain `SECURITY INVOKER` function owned
   by `enduva_owner` (RLS already lets the API read the user's own rows).
3. **At Auth, cached:** `GET /auth/v1/user` with the request's token, in the same transaction before any lock or
   write (a 3-second timeout; a cache hit makes no call). A positive answer is cached in process per `session_id`,
   bound to `sub`, for **30 seconds** (bounded LRU, 10 000 entries).
   - **Authoritative denial** (`401`, or `403` with `session_not_found`, `user_not_found`, `user_banned` or
     `bad_jwt`): `401 unauthorized`, and the session's cached positive is **evicted** and replaced by a negative
     entry until the token's `exp`, so a later outage can't resurrect it.
   - **Unavailable** (network error, timeout, `5xx`, `429`): a cached positive younger than **5 minutes** is used;
     otherwise the existing `503`. `429` counts as unavailable (logged and reported to GlitchTip), and there is no
     retry inside the request.
   - Any other answer (another `4xx`, an unparsable body) is `503` and is reported; it never counts as a positive.
   So a sign-out, ban or user deletion done **directly at Auth** takes effect within 30 seconds (or 5 minutes during
   an Auth outage); anything our API revokes takes effect at its commit. The API runs as a single instance, so an
   in-process cache is enough; a second instance would just call Auth more often.

**Session expiry.** Today the SQL refuses a session past `not_after` (Auth's time-box or inactivity timeout).
`GET /auth/v1/user` doesn't, so such a session's access tokens stay accepted until their own `exp` (the project's
`jwt_expiry`, 3600 seconds); Auth refuses the refresh, so the session can't continue past that. The production
project configures no time-box today. PR 2 adds a test against local Auth with a short time-box that pins this
behaviour (accepted until `exp`, refresh refused).

#### Account lock, profile creation and account deletion

`app.profiles.user_id` loses its foreign key to `auth.users`; `profiles` stays the root of the account's cascade.
The race ADR-0002 closed with the foreign key's key-share lock (a first request inserts a profile just before the
deletion and commits after the purge) is closed by a per-account transaction advisory lock (`account:<user_id>`).
**Every writer of account existence takes it first**: `createFirstProfile`, `DELETE /v1/me` (including its Auth
marker write), the reconciliation job, and the purge's final step. Lock order is account lock, then the device lock
(`lockAccountDevices`), as everywhere today. The profile insert checks for a deletion row in a statement after taking
the lock, so either the profile commits first (the purge sees it) or the insert waits and sees the deletion (READ
COMMITTED takes a new snapshot per statement).

`DELETE /v1/me` becomes, in the request transaction:

1. The `account_deletion` privacy event, durable in the log before anything else (as today, ADR-0007).
2. Under the account lock, **mark the account at Auth** (admin `PUT`): `ban_duration` far in the future and
   `app_metadata.enduva_deletion_requested_at`. This is the deletion's record outside our rollback boundary (see
   Restores) and makes Auth refuse the account's refresh tokens and `GET /auth/v1/user` at once. If Auth fails, the
   request answers `503 auth_unavailable`, but the deletion still completes: the logged event is durable, and the
   worker's privacy-log reconciliation records the deletion from it, as when the process stops before the commit.
3. The deletion row, revoking the devices; commit.
4. The worker purges as today and **hard-deletes the Auth user last**.

If step 3 never commits (an error after the marker, or a first request whose profile insert rolls back with it), the
log event and the marker record it. The reconciliation jobs complete it.

**Auth reconciliation job (new, worker; hourly, and as a restore step).** It works from Auth, not from profiles:

- **Marked users:** every Auth user with `enduva_deletion_requested_at` gets a deletion row (under the account lock;
  idempotent) and is purged, whether or not a profile exists. The purge already treats a missing profile as nothing
  to delete and ends with the Auth hard delete.
- **Absent users:** every user ID that has a profile, a pending or completed deletion row, or rows in `app` that the
  purge removes, but is not in the Auth user list, is confirmed **per ID** with the admin `GET`; only a typed
  `user_not_found` counts (never another `404` or an error). Confirmed absences get a deletion row and are purged.
- **Mass-deletion guard:** if more than 5 users **and** more than 10 % of profiles would be newly deleted in one run,
  the job stops without deleting and reports to GlitchTip; an operator re-runs it with `--confirm-count <n>`. This
  catches a wrong `SUPABASE_URL` (for example a drill project) before it erases accounts, and never stalls a system
  with a handful of accounts (lead, 2026-12-13).
- A run that couldn't list Auth, confirm an absence or finish a purge fails as a whole and is retried; as a restore
  step it keeps maintenance mode on until it succeeds.

**Accounts deleted or suspended by an operator** go through our API, not the Supabase dashboard: an ops command
(`node dist/account-admin.js delete <user-id>` / `suspend <user-id>`, API image, worker credentials plus the Auth
secret key) runs the same steps as `DELETE /v1/me`, or for a suspension bans the user at Auth and records an
`app.account_suspensions` row that the session check treats like an ended session and the share lookup like a
deletion. Deleting a user in the dashboard is still handled, more slowly (Public shares below).

#### Apple tokens

`app.apple_subject()` read `auth.identities`. The Apple identity's provider ID comes from the same
`GET /auth/v1/user` response (its `identities`, provider `apple`) and is cached with the session. The worker reads it
for account deletion through the admin `GET` of the user.

#### Public shares

`app.public_activity_share()` joined `auth.users`, so deleting or banning the Auth user hid a share at once. The join
goes; the existing conditions (profile exists, no deletion row, active `health_data` consent, live activity) stay, plus
no suspension row. To keep a dashboard deletion or ban from leaving a health share public until the daily
reconciliation, the share endpoint also checks the **owner at Auth** (admin `GET` of the user), cached per owner for
**60 seconds**:

- the user is gone (`user_not_found`), banned or marked for deletion → the share answers as not found, and the owner
  is queued for an immediate reconciliation;
- Auth unavailable and no cached positive → the share answers with the existing `503`, never with the content
  (fail closed);
- cached positives are evicted on any denial, as for sessions.

So a share disappears within 60 seconds of a deletion or ban made anywhere, and at once for one made through our API
or ops command. The function moves to `enduva_definer`.

#### Watch link consume and registration

`app.consume_device_link()` read the email and status from `auth.users` and the issuer's session from
`auth.sessions`; `app.lock_device_link_issuer()` locked the issuer's session row.

- **Consume** stays a single-statement, single-use consume owned by `enduva_definer`. It returns the link, the user
  and the issuing session only if the account has no deletion or suspension row and the issuing session is neither in
  `app.ended_sessions` nor a revoked device. The API then reads the user's email and ban state with the admin `GET`
  before it mints the Watch's session with `generate_link`, as today.
- **Registration** keeps both locks of today's flow, in order: the account lock, then the account's device lock
  (`lockAccountDevices`), which `POST /v1/devices/revoke-all` also takes. Under them, the API re-checks the issuer as
  the consume does. A revoke-all that came first has ended the issuer session; one that comes later revokes the new
  Watch.
- **What our tables can't see:** an iPhone that signs out at Auth without a successful revoke-all. The installed app
  attempts revoke-all, **ignores its failure** and signs out at Auth anyway
  ([`AuthModel.signOut`](../../apps/apple/EnduvaKit/Sources/EnduvaKit/Auth/AuthModel.swift)), so during an API outage
  an ordinary sign-out leaves a code it created usable until it expires (two minutes, single use). Today the
  `auth.sessions` check closes that window; after this change it stays open for at most those two minutes. Accepted:
  the code is single-use, bound to the account, and was created by that same signed-in iPhone moments before.
- **If Auth fails after the code was consumed** (admin `GET`, `generate_link` or verify), the code stays used and the
  exchange answers as for a used code today (no new response); the user retries with a new code from the iPhone.

#### Ending sessions at Auth

`app.end_current_session()` and the `end_revoked_device_session` trigger deleted `auth.sessions` rows, which ended the
session at Auth in the revoking transaction ([ADR-0005 → What the Watch's session can do at Auth](0005-watch-device-session.md#what-the-watchs-session-can-do-at-auth): a recent magic-link
session can set a password without reauthentication and can sign out other sessions, so a revoked Watch must lose its
Auth session, not only its API access). Without access to `auth.sessions`:

- **Revoked devices (Watch).** The API already sees the Watch's refresh token once, when it mints the session
  (`generate_link`, then `verify`). It stores it encrypted (`app.device_session_secrets`: device, ciphertext; the
  Apple-token key and scheme; worker-readable, never returned by the API). Revoking a device (`DELETE
  /v1/devices/{id}`, revoke-all, deletion request) enqueues, in the revoking transaction, an
  `end-device-session` job. The worker presents the stored refresh token to Auth and classifies the answer:
  - **any successful refresh** (the token is current, or Auth returns a usable pair for a rotated token within its
    reuse interval or under the parent-token exception): the worker immediately calls `POST /logout?scope=local` with
    the new access token, and the job completes only when that logout succeeds; a failed logout retries with the new
    refresh token, which the job keeps (encrypted) in place of the old one;
  - **definitive invalidation** (Auth refuses the refresh as already used, revoked or not found, or the session as
    not found; with reuse detection, presenting a rotated token outside those exceptions revokes the session's whole
    token family): the session can no longer refresh, its last access token expires within `jwt_expiry` while our API
    refuses it from the revocation's commit, and the job completes;
  - **transient** (network, `5xx`, `429`): retry with backoff.
  On completion the stored secret is deleted. PR 2 pins all three outcomes in tests against local Auth. If reuse
  detection doesn't revoke the family there, the fallback is `POST /logout?scope=others` with the revoking request's
  own token, which is valid only while that request runs: the API calls it right after the commit and, on failure,
  again on the caller's next request (whose token is current); ADR-0010 is amended before PR 2 merges.
- **The revoke-all's own session** (iPhone sign-out). The calling session goes into `app.ended_sessions` in the
  transaction (refused by our API from the commit); after the commit the API calls `POST /logout?scope=local` with
  the caller's token. The app signs out at Auth with the same token anyway. A failed attempt is not remembered as
  done: the next request with a token of that session is refused locally and tries again.
- **Revocations are mirrored at Auth** so they survive a database restore (see Restores). Every revocation that ends
  a session other than through account deletion (revoking a device, revoke-all for the other devices and its own
  session) first adds the session IDs to the user's `app_metadata.enduva_ended_sessions` (admin `PUT`, under the
  account lock, as a read-modify-write of the whole `app_metadata` value that the deletion marker shares), and only
  then commits. If Auth fails, the revocation fails with the existing `503` and nothing changed; a mirror entry whose
  transaction didn't commit is applied by the next reconciliation, which honours what the user asked for. An entry is
  removed only after Auth has confirmed the session's end (the job completed or the revoke-all's logout succeeded), so
  the list holds only sessions that could still come back and stays a few IDs long. Account deletion needs no entries:
  the deletion marker already refuses every session of the account.
- **The Auth-side boundary, explicitly:** for a revoked Watch, Auth-side capabilities end when the job runs (seconds
  after the revocation, or after an Auth outage ends), not inside the revoking transaction; after it, at most one
  access token of that session lives until `exp`, refused by our API. This replaces ADR-0005's "ends at Auth in the
  same transaction"; ADR-0005 gets a pointer here in PR 2.
- Both functions and the trigger are dropped at the cutover (Delivery).

**Device registration** of a Watch's new session reads `session_id` from the minted token's claims (as today); nothing
else touched `auth`.

### Privacy log in the one database

The log keeps its event format (`account_deletion`, `consent_change`, `health_data_purge`) and its guarantees inside
the database: table `privacy_log.events` owned by `privacy_log_owner`, a trigger that rejects `update`, `delete` and
`truncate` for every role, `seq` and `recorded_at` assigned by the database, `INSERT` on the writer columns and
`SELECT` for `enduva_api` and `enduva_worker`, nothing else.

- **Written in the same transaction as the change.** Being in the same database, the event and its effect now commit
  together: there is no "event without effect" window, so the worker's scan for logged deletions the database is
  missing goes away. Storage deletions still happen after the commit and stay retried as today.
- **Removed:** the separate container and volume, `privacy-log-migrate`, `PRIVACY_LOG_*` variables, the instance
  identity and `app.privacy_log_binding` (one database cannot be bound to a different log), and
  `PRIVACY_LOG_ENABLED`'s disabled mode (the owner's 2026-12-01 reason was running without the extra container; with
  the log being a schema, it always exists). Readiness keeps its `privacyLog` field and value set, now reporting that
  the schema is migrated, so its response shape doesn't change.
- **Replay** (`node dist/privacy-replay.js`, same idempotent rules as ADR-0007) stays for restores of **Storage** and of
  the database where the log survived (for example a point-in-time restore), and runs the Auth reconciliation first.

### Restores and the rollback boundary

A restore of the database now also rolls back the log. ADR-0007's requirement 1 is therefore met by **Supabase Auth**
for what must survive a restore, because a restore of our database doesn't touch it.

- **Account deletions** survive in Auth: the user is marked before the deletion commits and hard-deleted at the end of
  the purge. After a restore, reconciliation re-applies every deletion made after the backup (the user is gone or
  marked at Auth), whether or not the restored database still has a profile. This covers G1.4's "user deleted after
  the backup" and "deletion interrupted between the marker and the cleanup" cases.
- **Sessions revoked after the backup.** A dump taken before a revocation restores the device as active, has no
  `ended_sessions` row and no queued `end-device-session` job. Two mechanisms close this, neither depending on the
  restored database:
  - **Revocations whose Auth side was still pending** are in the Auth mirror. Reconciliation (a restore step) reads
    every user's `enduva_ended_sessions` and re-applies each entry: an `ended_sessions` row, the matching device marked
    revoked (so it gets the wipe signal again), and a new `end-device-session` job. The session check refuses by
    `session_id`, which a refresh keeps, so such a session is refused even if it refreshes after the restore.
  - **Revocations whose Auth side had completed** (their mirror entry was removed) are refused by Auth: the session
    no longer exists, or its token family is revoked and it can't refresh. For its last access token the restore sets
    an **issued-at cutoff**: `app.auth_cutoff` (one row, written by the restore runbook as the migrator) makes the
    session check refuse tokens with `iat` before the restore with `401 unauthorized`. Clients whose session is still
    valid continue after a refresh (an installed app that treats the `401` as a sign-out asks the user to sign in
    again, accepted for a disaster restore).
  The G1.4 drill pins both: a device revoked after the backup whose job had not run (pending, mirror entry present)
  and one whose job had completed; neither gets back in, before or after a refresh.
- **Consent withdrawals and health-data purges made after the backup** are **not** in Auth, so a restore of an older
  dump loses them. That is a gap against G1.4's acceptance ("a retained account that withdrew consent and had its
  health data purged after the backup").
  **Owner decision (2026-12-13, #608):** no privacy-state mirror in Auth. A restore relies on the runbook and the
  backups below, which keep the window small but not empty.

**Restore procedure** ([`docs/runbooks/database.md`](../runbooks/database.md#restore), delivered in PR 4; G1.4 drills it):

1. Maintenance mode: API and worker stopped (the compose profile is switched off), nothing else writes.
2. Restore the database dump into a fresh volume; run `db-migrate` (it only bootstraps roles and checks the history).
3. Restore the Storage buckets from their copies (below) where objects were lost.
4. Write the issued-at cutoff.
5. Run reconciliation (deletions and the mirrored session revocations), then replay: deletions (including deletion rows already marked complete and every account
   reconciliation found deleted after the backup) have their Storage prefixes swept again, after the objects were
   restored, so a restored object of a deleted account doesn't survive.
6. Verify (the runbook's checks), then start the API and the worker.

Auth or Storage unavailable during 5: the step fails and is repeated; maintenance mode stays on. Nothing in steps 1–5
needs the public API.

**Drills never touch production Auth or Storage.** A scratch restore (G1.4) runs against a separate Supabase project
or the local Supabase stack, with its own keys and buckets and synthetic users; the production secret key is never
configured in a drill. The mass-deletion guard stops a reconciliation that would delete most accounts because it is
pointed at the wrong project.

### Migrations and tooling

- **History rewritten once, in place.** Because production starts fresh, no database has to keep the old history. The
  cutover PR edits the existing migration files so the whole chain applies to plain Postgres: the `auth` couplings
  above replaced, the foreign key to `auth.users` dropped, the Supabase role revocations and `storage.buckets` inserts
  removed, `create role` moved to bootstrap, definer functions created by `enduva_definer`, the catalog moved to
  schema `catalog`. Files keep their names, comments and journal entries, so the diff shows only what changed and the
  security reasoning stays next to the SQL. The directory moves from `supabase/migrations` to `db/migrations`
  (drizzle-kit `out`); the drizzle journal and snapshots move with it, journal indexes stay unique. New migrations are
  stamped after the newest file on `main` at the time.
- **Runner:** a small first-party runner in `@enduva/db` (`db-migrate`, about the size of today's catalog
  provisioning), also built into the API image as `dist/db-migrate.js`. It takes a session advisory lock, checks the
  gate (below), runs the bootstrap phase as `postgres`, then applies each unapplied file in name order as
  `enduva_migrator`, **one transaction per file that also inserts the file's row** (`version`, `name`, SHA-256) into
  `enduva_migrations.applied`, so the ledger never disagrees with the schema. It refuses an unapplied file older than
  the newest applied one (re-stamp instead) and an applied file whose checksum changed. drizzle-kit still only
  generates SQL; `drizzle-kit migrate` and `push` stay unused.
- **Online preparation for [AI personal records](../personal-records.md) (#525).** Under the same gate and run
  lock, the migrator builds a unique index concurrently before the table migration and refreshes 64 streams per
  transaction before the readiness migration. Both steps are retryable. An interrupted run can leave a preparatory
  index or partially populated derived rows outside the ledger. The two migration files still commit atomically
  with their respective ledger entries. No new reader starts before readiness.
- **Production gate.** The runner is a one-shot compose service `db-migrate` (API image) that the API and the worker
  depend on (`service_completed_successfully`), like `food-catalog-migrate` today. The database is no longer reachable
  from GitHub Actions, so the receipt check is split:
  - **In the deploy job, before any production change** (unchanged): `tools/receipt-gate.mjs` validates the receipt's
    kind (production receipt), the exact SHA, the image digests and the candidate's migration set (versions and
    checksums of the checkout) against the baseline the receipt was verified with. Only then is the compose rendered
    and deployed.
  - **In `db-migrate`, before bootstrap or any write:** the deploy job renders the receipt's **baseline** (applied
    versions with checksums) and the candidate's **migration set** into the compose file next to the image digests.
    Under its lock, `db-migrate` reads the ledger and proceeds only if it equals the baseline **followed by a prefix
    of the candidate's set, in order, with matching checksums**. A prefix is a state the verifier passed through on
    the way from the baseline to the full set, so resuming from it needs no new receipt: a deploy that failed after
    file N is re-run as is and continues at N+1. Anything else (an unknown version, a checksum mismatch, a ledger
    behind the baseline) exits non-zero; the API and the worker don't start and the deploy fails.
- **Reading the baseline.** The pipeline's `baseline` job reads the applied versions and checksums from a new
  unauthenticated `GET /v1/health/migrations` (no other endpoint changes, so strict client decoders see nothing new;
  the migration files are public in this repository). If the API is down (for example after a failed migration that
  needs a fixed file), the deploy workflow takes the baseline as a `workflow_dispatch` input, copied from the
  `db-migrate` log (it prints the ledger on every run); the verifier then **re-verifies** the new candidate against
  that baseline in the isolated environment and issues a fresh receipt, and `db-migrate`'s gate still refuses it if it
  doesn't match the database.
- **First deployment (cutover).** The old stack has no endpoint. The cutover commit adds `deploy/cutover.json`
  (`{"baseline": "empty"}`); while it exists the `baseline` job uses the empty history and the verifier verifies the
  full set from empty. `db-migrate`'s gate checks that the new volume's ledger is empty (or a prefix, on a re-run).
  The first PR after the cutover deletes the file; from then on a missing endpoint fails the job instead of falling
  back to empty.
- `deploy/scripts/db-push.sh` and the TLS check in `applied-migrations.sh` go; `deploy-production.yml` no longer
  installs the Supabase CLI for migrations (it keeps `tools/supabase-auth-bootstrap.mjs --verify`, which now also
  verifies the Storage buckets).
- **Local development:** `pnpm db:start` starts a pinned `postgres:18.7` container (`db/compose.yaml`, port 54340) and
  `pnpm db:reset` drops and recreates the database, runs bootstrap with development passwords, the migrations and
  `db/seed.sql` (app rows only). Auth and Storage come from `supabase start` with the database-facing services
  excluded (`studio`, `postgres-meta`, `realtime`, `edge-runtime`, `logflare`, `vector`); its own database then holds
  only Auth's and Storage's data and the synthetic users of `supabase/seed.sql`, reduced to `auth.users` rows. The
  synthetic user IDs stay fixed, so app seed rows and Auth users match.
- **CI:**
  - `@enduva/db` integration tests (RLS, catalog, escape attempts) need only the Postgres container: they set claims
    directly and never needed Auth. The JWKS round trip moves to the API's tests.
  - API integration tests, web e2e and the isolated candidate run the Postgres container **and** `supabase start`
    with the exclusions above, so token issuance, `GET /auth/v1/user`, refresh-token reuse, magic links,
    `generate_link` and Storage are the real Supabase implementations, as in production. Unit tests that only need
    verified claims use an in-process test signer and a stubbed `/auth/v1/user`.
  - The candidate replays the production baseline with the runner (not `supabase db push`) into a fresh container.

### Backups (G1, #32)

- **Database:** a nightly logical dump by a `db-backup` service in the stack, as `enduva_backup`: `pg_dump -Fc` of
  `enduva` (all four schemas, so the log and the data restore to the same point) and `pg_dumpall --roles-only
  --no-role-passwords` (bootstrap sets passwords), encrypted with `age` to a public key whose private key is held off
  the host, uploaded off the host.
- **Storage objects:** Supabase's database backups don't contain object bytes. The nightly copy of the irreplaceable
  buckets that [`06-deployment.md`](../plan/06-deployment.md#observability--operations) already plans (`activity-files`
  originals, `avatars`; encrypted, 30-day retention; `meal-photos` and `exports` excluded) stays unchanged and goes to
  the same off-host target. The restore procedure above restores from it before replay.
- **Off-host target and retention** are an owner decision (it needs a storage provider: cost and account, W12). Until
  G1 the data is synthetic and dumps on the host volume are enough; the off-host target is a G1 prerequisite and
  belongs to G1.4 (#32), whose restore drill also proves the privacy restore above.
- **Point-in-time recovery** (WAL archiving, e.g. with pgBackRest) is optional and decided with the off-host target; it
  shrinks the window of the consent gap above but doesn't replace the pending Auth mirror.
- T13a's Supabase Pro upgrade at G1 now only matters for Auth and Storage.

### Cutover (fresh start, a single switch)

PR 2 merges first, on today's stack. PRs 3 and 4 are one switch:

- **One main-targeting PR at the end.** PRs 3 and 4 are developed and reviewed as a stack (PR 4 based on PR 3's
  branch) to keep each review readable. They land through **PR 3, which targets `main`**: once both layers have a
  verdict, PR 4 is merged into PR 3's branch (no deploy: not `main`) and closed as merged. That changes PR 3's head
  and brings in the upper layer, which the clean-merge exception of AGENTS.md doesn't cover, so the combined head gets
  a **fresh Sol review** (a delta review against the two reviewed heads) and **all required checks green on that
  head**, under the normal merge rules (including the interim CLA gate's `main` base). Only then does the lead merge
  PR 3 into `main`: one push to `main`, one deploy. PR 3 is never merged into `main` without PR 4.

The steps, with the **point of no return** marked:

1. **Prepare (reversible).** The owner adds the new Dokploy variables (`POSTGRES_PASSWORD`, `DB_MIGRATOR_PASSWORD`,
   `DB_API_PASSWORD`, `DB_WORKER_PASSWORD`, `DB_BACKUP_PASSWORD`; `FOOD_CATALOG_APP_PASSWORD` kept) **next to** the old
   ones; nothing is removed. The owner signs out on every device (the iPhone's sign-out revokes the Watch), so no
   client holds a session into the switch.
2. **Switch (reversible).** The stack merge deploys: the new compose stops the old API, worker, `food-catalog` and
   `privacy-log` containers (old writers quiesced), keeps their volumes, `db-migrate` builds the new database from
   the empty baseline, the new API and worker start, the smoke test runs. The deploy sets `AUTH_USERS_CREATED_AFTER`
   to the switch time: until the owner removes it, the session check refuses (`401 unauthorized`) any Auth user created
   before the switch, so an old session can't write into the empty database. The old Supabase database is untouched.
3. **Verify (reversible).** A new synthetic test account (created after the switch) signs in, syncs, links a Watch,
   is deleted. **Rollback until here** is a redeploy of the previous digests and compose: the old variables, volumes
   and Supabase database are all still in place, and the owner's old account still exists.
4. **Point of no return.** The owner deletes the old account in Supabase Auth, signs up again and removes
   `AUTH_USERS_CREATED_AFTER`; Hevy re-syncs. From here a rollback would leave the old data without its account, so
   recovery is forward only.
5. **Cleanup, at least 7 days later.** Remove the old variables (`PRIVACY_LOG_*`, `FOOD_CATALOG_DB_PASSWORD`, the
   Supabase database URLs), the old `food-catalog` and `privacy-log` volumes, and in the Supabase project the `app` and
   `pgboss` schemas, the custom roles and the old Storage objects (a runbook step, not a migration).

### Delivery

1. **This ADR** (docs only).
2. **Decouple from `auth`, expand only (deployable on today's stack and rollback-safe).**
   - New forward migrations **add** `app.ended_sessions`, `app.account_suspensions`, `app.device_session_secrets`,
     `app.auth_cutoff` and the new routines; they **keep** every existing function and the
     `end_revoked_device_session` trigger, so the running (old) API keeps working during the rollout and after a
     rollback to the old binaries, and Auth-side revocation stays immediate on today's stack.
   - The new API uses the new routines (cached Auth check, Apple subject from Auth, deletion marker, reconciliation,
     share owner check, device session secrets and the `end-device-session` job, the Auth revocation mirror, account
     lock) and stops calling
     `app.apple_subject()`, `app.lock_device_link_issuer()` and `app.end_current_session()`.
   - **No API contract change:** the same endpoints, response keys and statuses, including `401 device_revoked` and
     the wipe it triggers. PR 2's tests run the existing contract and device-revocation flows (iPhone sign-out, Watch
     revoke, account deletion, share access) against the new code, and the PR description records the same check on
     an installed TestFlight build.
3. **Plain Postgres tooling (contract):** history rewrite (where the old functions and trigger simply no longer
   exist), `db/migrations`, bootstrap, runner, local `db:*` scripts, CI jobs, `@enduva/db` test changes, catalog to
   schema `catalog`, privacy log as schema.
4. **Stack and deploy:** compose (`postgres`, `db-migrate`, `db-backup`; no `food-catalog`, `privacy-log`), deploy
   workflow and scripts, receipt baseline and `deploy/cutover.json`, `GET /v1/health/migrations`, `.env.example`,
   runbooks (deploy, cutover, restore, privacy restore), `02-architecture.md` and `06-deployment.md`. The installed
   TestFlight flows are checked again on the switched stack in step 3 of the cutover. PR 4 lands through PR 3 as
   described under Cutover: the combined, main-targeting head is reviewed again and its required checks pass before
   the single merge.

### Amendments from delivery step 3 (2026-12-15)

Step 3 ([#608](https://github.com/soeenplop/enduva/issues/608)) kept the security model above and chose the simpler
variant where this ADR describes a more elaborate one (owner: a running product over rare edge cases):

- **Baseline layout:** the rewritten history is one baseline split into topic files (`db/migrations/2026121402xxxx_baseline_*.sql`:
  tables, account, job queue, sync, activities, strength, plans, nutrition, coach, health-data purge, catalog,
  privacy log, exercise library), not the old files edited one by one. Data-only steps of the old history (backfills,
  one-off cleanups) are left out: a fresh database has no data. Every file runs as `enduva_owner` unless it switches
  role itself (`set role catalog_owner`, `privacy_log_owner`, `enduva_definer`).
- **Runner:** the ledger `enduva_migrations.applied` keeps each file's SHA-256 and the runner refuses an applied file
  whose content changed. The receipt gate on the expected baseline and `GET /v1/health/migrations` are step 4.
- **Passwords:** the runner computes each login's SCRAM-SHA-256 verifier and passes it in a transaction-local
  setting (`enduva.verifier.<role>`), not a psql variable, so no shell or psql is needed in the image and no plaintext
  password reaches the server or its log; bootstrap refuses anything but a verifier. Server logging (including
  `auto_explain`) is off for that transaction as well.
- **Transaction control in migrations:** the runner splits each file the way PostgreSQL's lexer does and refuses
  transaction control and `BEGIN ATOMIC` bodies before running it. At run time, the ledger row is written first with a
  deferred check that fails any commit before the runner marks the file complete, and the statements run one by one
  with a transaction ID check after each.
- **Catalog access:** the API and the worker read the catalog in their normal request or job transaction (their roles
  have `SELECT` on `catalog`). `food_catalog_app` is the login of the import jobs and the scheduled catalog sync only;
  it may replace the BLS rows, write OFF products through `catalog.off_import_products()`, prune OFF products and keep
  the sync cursor in `catalog.sync_state`.
- **Temporary objects:** `TEMP` on the database is revoked from `PUBLIC`, so no role can shadow a function's objects
  with temporary ones.
- **Privacy log:** `privacy_log.events` has no row-level security (only the replay reads across users; the log holds no
  health data). A `DELETE /v1/me` whose Auth mark fails answers `503 auth_unavailable` and stores nothing, its event
  included.
- **JIT** is off for the application database (bootstrap): on our short RLS-filtered queries it cost more than it
  saved.
- **Local development:** `db:new <name>` creates an empty migration for hand-written SQL (instead of `db:custom`);
  the local Supabase stack also excludes PostgREST and Supavisor (`db:start`), since nothing uses the Data API or the
  pooler any more.

### Amendments from delivery step 4 (2026-12-15)

Step 4 ([#608](https://github.com/soeenplop/enduva/issues/608)) builds the stack and the deploy as above, with these
changes:

- **Loopback port:** `postgres` publishes its port on the host's loopback interface only
  (`127.0.0.1:${POSTGRES_HOST_PORT:-5433}`), never on the network and never with a domain. The catalog sync's host
  cron job and an operator's restore connect through it; everything in the stack still uses the internal network.
- **Split receipt check:** the deploy job checks the receipt's kind, SHA, image digests and migration set, and that
  its baseline is a prefix of that set with matching checksums. It no longer compares the applied history: it can't
  reach the database. `db-migrate` does, under its lock (above). The baseline therefore carries each file's SHA-256,
  and the receipt records it.
- **Smoke test:** the deploy's smoke test checks the public hosts only. The worker's `smoke` job (enqueued and
  consumed after the start) is checked by the verifier, against the candidate's own database.
- **Backups:** `db-backup` keeps 14 days of unencrypted dumps on the host volume `db-backups`; `age` and the
  off-host copy stay with G1.4 (#32), as decided above. `BACKUP_ONCE=1` runs it once (the verifier reads such a
  dump back).
- **Cutover guard:** the owner sets `AUTH_USERS_CREATED_AFTER` in Dokploy while preparing (step 1), not the deploy:
  the stored compose stays the same for a redeploy and a rollback. Old containers whose service left the compose
  file (`food-catalog`, `privacy-log`) may keep running as orphans until the cleanup; nothing connects to them.
- **Bucket check:** `tools/supabase-auth-bootstrap.mjs` creates (`--apply`) and verifies (`--verify`) the Storage
  buckets through the Storage API, so the deploy job needs a `SUPABASE_SECRET_KEY` secret instead of
  `SUPABASE_DB_URL`. `--buckets` does the buckets alone, without the Management API, so preparing the cutover can't
  change Auth.
- **Storage sweeps during the cutover:** while `AUTH_USERS_CREATED_AFTER` is set, the worker pauses the sweeps that
  delete objects no row names (stream revisions, import originals, meal photos, export ZIPs). The old stack's objects share the
  buckets and the new database names none of them, so they survive until the point of no return.
- **Gate before any write:** `db-migrate` checks the whole ledger against the files (not only the baseline) before
  bootstrap, and under the gate never creates a missing database.
- **A migration that fails in production** never committed, so a PR may fix or remove it in place if it lists the file
  in `db/migrations/replaced.txt` (the immutability check allows exactly that); `db-migrate` refuses the changed
  checksum should production have applied it after all.
- **Local image stack:** the API, the worker, `db-migrate` and `db-backup` of `deploy/compose.yaml` (and so the
  verifier) join the local database's compose network instead of going through the host, whose loopback-published
  port a Linux container can't reach.
- **Restore without psql in the API image:** the issued-at cutoff is written as `postgres` through `psql` in the
  database container (`app.auth_cutoff` forces row-level security and has no write policy, so the migrator can't).
- **Runbooks:** [`database.md`](../runbooks/database.md) (access, backups, restore including the privacy replay, the
  catalog sync) and [`cutover.md`](../runbooks/cutover.md) (the one-time switch) instead of separate restore and
  privacy-restore runbooks.

## Consequences

- **The `auth` schema is no longer part of our trust model.** The request path depends on Supabase Auth being
  reachable (it already did for token refresh); the local check answers revocations without Auth, and the cache and
  the 5-minute stale window bound the impact of short Auth outages.
- **Weaker in bounded edges than today:** (our clients sign out through `POST /v1/me/sign-out` or `revoke-all`
  first, which takes effect at once) a sign-out or ban done directly at Auth takes up to 30 seconds to reach our
  API (5 minutes during an outage) and a share up to 60 seconds; a session past Auth's `not_after` keeps its last
  access token until `exp`; a revoked Watch's Auth session ends seconds after the revocation, not inside it; an
  iPhone sign-out during an API outage leaves its last link code usable for up to two minutes. Everything our API
  revokes is still effective at commit.
- **Simpler privileges:** no function owned by a login role, no Supabase role to keep out, no Data API to defend
  against. `BYPASSRLS` exists only on `enduva_definer` (owns functions, nothing else) and the read-only
  `enduva_backup` login.
- **One backup restores data and log together.** Deletions survive a restore through the Auth deletion marker, revoked
  sessions through the Auth revocation mirror and the issued-at cutoff; consent withdrawals and purges accept the
  window of the latest backup (no Auth privacy-state mirror, owner decision 2026-12-13).
- **Revocations need Auth:** revoking a device or signing out with revoke-all fails with the existing `503` while
  Auth is unreachable, because the mirror is written first (the installed iPhone still signs out locally).
- **Operations move to us:** Postgres upgrades, tuning and disk space on the Dokploy host. Major upgrades use
  `pg_dump`/restore into a new volume, the same path as a restore drill.
- **T13 and T25** are amended in [`00-decisions.md`](../plan/00-decisions.md): Supabase is used for Auth and Storage;
  local development uses a Postgres container for data and `supabase start` for Auth and Storage.
