# ADR-0007: Privacy event log outside the rollback boundary

- **Status:** Proposed (task G1.3, issue [#31](https://github.com/soeenplop/enduva/issues/31)). Becomes Accepted when
  the PR merges under the normal merge rules ([`AGENTS.md` → Merging](../../AGENTS.md#merging), W12).
- **Date:** 2026-11-30
- **Superseded in part** by [ADR-0010](0010-self-hosted-postgres.md) (2026-12-13): the log becomes the append-only
  schema `privacy_log` in the one self-hosted database. The separate container, the instance binding and the modes go;
  deletions survive a restore through Supabase Auth. Event format, replay rules and the health-data purge stay.
- **Decisions affected:** T13, T13a, T25 ([`00-decisions.md`](../plan/00-decisions.md));
  [`06-deployment.md` → Backups](../plan/06-deployment.md#observability--operations),
  [`02-architecture.md` → health-data consent](../plan/02-architecture.md)

## Context

Account deletions, consent changes and health-data purges are irreversible for the user. A restore of the main
Supabase database (daily backup, later maybe PITR) or of the Storage backup would bring back an account that was
deleted, a consent that was withdrawn, or health data that was purged after the backup was taken. So each of these
events must be recorded somewhere a restore of the main database and of Storage doesn't roll back, and a replay must
apply the record to the restored system before any API or worker serves it (G1.4 restore drill).

Requirements:

1. **Outside the rollback boundary:** not in the Supabase project's database or Storage.
2. **Durable before the action:** the API and the worker write the event and wait for it to be durable before the
   irreversible action or state change.
3. **Append-only and idempotent:** no update or delete through the application; writing the same event twice
   stores it once.
4. **Reachable** from the API, the worker and the replay command, and **testable locally** without cloud credentials.
5. **No new paid service or account** without an owner decision (W12: costs and third-party contracts).

## Options

| Option | Rollback boundary | Cost / accounts | Notes |
| --- | --- | --- | --- |
| **A. Separate small Postgres in the Enduva Dokploy stack** | Own volume on the Dokploy host, not part of any Supabase restore | None: runs on the host we already pay for (like GlitchTip's Postgres, 0.12e) | Same driver and tooling as the main DB; append-only by trigger and grants; transactions give "durable before" for free (`commit` returns after the WAL flush) |
| B. Versioned S3 bucket with object lock | Outside | Needs an S3 provider account (Hetzner Object Storage, R2, …): new account and monthly cost | Strongest immutability (WORM); one object per event, listing for replay; MinIO stand-in locally |
| C. Second Supabase project | Outside, but its own backups and restores | Second project: Free tier pauses, Pro costs | Pausing makes it unusable as a write-ahead target |
| D. A table in the main database | **Inside**: rolled back by a restore | None | Fails requirement 1 (that is today's `app.account_deletions`) |

## Decision

**Option A: a dedicated Postgres 18 container `privacy-log` in the Enduva production compose stack on Dokploy**,
with its own named volume and its own database `privacy_log`. It is only on the stack's internal network: the API,
the worker and the replay command (run with the API image, `node dist/privacy-replay.js`) reach it at
`privacy-log:5432`; nothing else does.

- **Schema** ([`apps/api/src/privacy-log/provision.ts`](../../apps/api/src/privacy-log/provision.ts)): one table
  `privacy_events` (`seq` identity for order, `id` uuid as idempotency key, `type`, `user_id`, `payload`,
  `recorded_at`), owned by the database owner. A trigger rejects every `update`, `delete` and `truncate`, also for the
  owner.
- **Two credentials.** The owner (the container's bootstrap user) is used only by provisioning, a one-shot
  `node dist/privacy-log-provision.js` run before the API and the worker start. It creates the table, the trigger and
  the runtime role (`privacy_log_app`, `LOGIN NOINHERIT`, no other attributes) and grants that role `CONNECT`,
  `SELECT`, and `INSERT` on the writer's columns only (`id`, `type`, `user_id`, `payload`), nothing else: `seq` and
  `recorded_at`, which replay trusts for order and time, are always assigned by the log database. The API, the worker and the replay use only the runtime role: it can't update,
  delete or truncate, and as it owns nothing it can't drop or disable the trigger, alter the table or create objects.
  Provisioning is idempotent and serialised by an advisory lock.
- **No implicit setup at run time:** the runtime role never creates the log. Reading or writing a database without
  the table fails with `PrivacyLogUnprovisionedError`, so a replay pointed at an empty or wrong database (e.g. a lost
  volume) fails instead of reporting success with an empty history.
- **Write path:** `append(event)` is a single `insert … on conflict (id) do nothing` in autocommit, so it returns only
  after Postgres has flushed the commit. The caller does the irreversible step only after it resolves; if the log
  can't be reached, the request fails with `503 privacy_log_unavailable` and nothing irreversible happens.
- **Order:** the log's `seq` is assigned by the log database. Changes of one user's consent purpose are serialised in
  the main database by a transaction advisory lock taken before the log write and held until the commit, so for each
  user and purpose the event with the highest `seq` is the state that took effect, also when no consent row exists
  yet.
- **A lost log volume is noticed, not silently replaced:** provisioning gives a new log a random identity
  (`privacy_log_instance`). The main database keeps the identity of its log in `app.privacy_log_binding`. The binding
  is only made explicitly: by the provisioning run that has just created the log (the first deploy; it gets the main
  database as the worker), or by an operator naming the expected identity to the replay after restoring a database
  that has none. Until it exists, the API answers `503 privacy_log_unavailable` to every deletion and consent change
  and the worker doesn't reconcile. If the volume is lost, the next deploy recreates the log under a new identity and
  its provisioning run fails on the binding, so the deploy stops before the API and the worker start. Every write,
  scan and replay also checks the identity on the connection it uses (read once per new connection), so a process
  that reconnects to a replaced log at the same address refuses it too.
- **Crash between log write and commit:** an account deletion has one event per user (a name-based ID), so a retry
  stores no second one. If the request stops after its log write, the worker reads all of the log's deletions on
  every run (a full scan, not a cursor: an event whose `seq` was allocated first can commit last),
  records any deletion the database is missing (marker and revoked devices, as the request would have) and the purge
  completes it. A consent change in that window takes effect at the next replay (see below).
- **Event types:** `account_deletion` (written before `DELETE /v1/me` records the deletion), `consent_change` (per
  purpose, grant with its text version or withdrawal, written before the consent row changes) and
  `health_data_purge` (with its cutoff, written by the worker's health-data purge before it deletes; see
  [Health-data purge](#health-data-purge)).
- **Replay** replays only the log the restored database is bound to; a database restored from before its first
  binding is bound only to a log the operator names (`PRIVACY_LOG_EXPECTED_INSTANCE`, its identity). It reads the entire log in `seq` order and applies it idempotently: every deleted account is marked and
  purged again (resumable, the 0.13b purge), every user's consent per purpose is set to its latest event, and every
  purge is re-run for data recorded before the event. Replaying twice changes nothing. A re-applied withdrawal keeps
  the logged time of the first withdrawal since the last grant (the endpoint also logs repeated, no-op withdrawals; a
  grant ends a withdrawn state, the next withdrawal begins a new one). If the backup already holds an older withdrawal
  and the user granted again and withdrew after the backup, replay restores that later period as a row of its own
  (the last logged grant, at its logged time, withdrawn when the current withdrawn state began), so the latest
  withdrawal on record is always the one the grace period runs from (the transaction-local `app.revoked_at`, which the revocation trigger accepts only between the
  grant and now), so a restore doesn't restart the grace period before withdrawn health data is purged. An Auth user
  without a profile (the backup predates their first request) gets one, as their first request would have created
  it; a user the restored Auth doesn't have is skipped.
- **Locally and in tests** the stand-in is a second database on the local Supabase Postgres, provisioned the same way
  (owner `postgres`, its own runtime role): it is outside the `postgres` database that `supabase db reset` and the
  tests' "restores" replace, and needs no cloud credentials. The local compose stack runs its own `privacy-log` container like production.

## Modes

Owner decision (2026-12-01): the system must also run without the `privacy-log` container. `PRIVACY_LOG_ENABLED`
(API, worker; default `true`) chooses the mode.

- **Enabled** (`true`, the default and the production setting): everything above. In production the log's services
  run under the compose profile `privacy-log` (`COMPOSE_PROFILES=privacy-log` in Dokploy). The apps fail closed on
  their own, not through Compose ordering (a failed dependency of an inactive-profile-capable service is only a
  warning to Compose): the API and the worker refuse to start with an enabled log whose URL is missing (production)
  or has no password; readiness (`GET /v1/health/ready`) answers `503 privacy_log_unavailable` unless the log answers,
  is provisioned and is the bound one, so the deploy's smoke test stops a rollout whose provisioning failed; and
  privacy writes answer 503 and change nothing in any of those cases.
- **Disabled** (`false`): no connection to the log is ever made. Deletions and consent changes proceed without being
  logged, nothing is bound or reconciled, readiness (`GET /v1/health/ready`) reports `"privacyLog": "disabled"`, and
  the replay command refuses to run with a message saying why. The stack deploys without the profile, so without the
  log container and its passwords. **What is lost:** a restore of the main database or Storage can bring back
  accounts deleted and consents withdrawn since the backup, with nothing to replay; G1.4's privacy-aware restore drill
  can't pass in this mode.
- **Disabled → enabled:** the log comes back without the changes made while it was off. Replay therefore lets the
  restored database win where it is newer: for each user and purpose it applies the latest logged consent event only
  if the restored rows hold no later change (last writer wins by time across the log and the restored database; on
  equal times a withdrawal wins). A withdrawal the backup holds from the disabled period is kept even though the log
  last saw a grant, and a re-grant from that period is kept over an older logged withdrawal. Changes from the disabled
  period that the backup doesn't hold are lost, as with any restore while disabled. Replay never moves the start of a
  grace period earlier than the restored database allows: a withdrawn state begins at the first logged withdrawal
  at or after the latest grant on record, logged or restored (comparing at stored Postgres precision), so a re-grant
  from the disabled period ends the earlier withdrawn state. Likewise, replay reconstructs a logged grant only when it
  is newer than any restored withdrawal, so a later no-op withdrawal cannot recreate an obsolete grant and restart the
  grace period. When in doubt the later time wins: a longer grace period is safe, a shorter one isn't. In enabled mode the database is
  never newer than the log except by a change's own commit (a withdrawal is stamped after its log write), which
  already shows the logged state. A log that was never provisioned is bound by its first provisioning run, as on a
  first deploy.

## Health-data purge

Added with issue #212 (2026-12-12). Once a user's `health_data` consent has been withdrawn for 30 days without a new
grant (02-architecture → health-data consent), the worker
([`apps/api/src/consent/health-purge.ts`](../../apps/api/src/consent/health-purge.ts)) purges their health data:

- **Logged first, under the consent lock.** In one transaction it takes the advisory lock that
  `PUT /v1/me/consents/health_data` takes, re-checks that the purge is due, writes `health_data_purge` with the cutoff
  (the transaction's time, exact to the microsecond) to the log, and only then deletes. A grant either commits before
  (the purge isn't due any more) or waits for the purge's commit. With the log enabled but unreachable nothing is
  deleted; in disabled mode the purge runs unlogged.
- **The cutoff decides what goes.** `app.health_data_purge_rows` deletes the user's health-data rows **created
  before the cutoff** (activities, imports, VO2max, body metrics, diary and water entries, workouts, active energy,
  medication, nutrition goal, thresholds, food recognitions, overall analyses, Hevy workout links; children cascade)
  and clears a height **written before the cutoff** (`profiles.height_updated_at`, stamped by a trigger). Both times
  are set by the database, never by a client, so the same cutoff applied to any restore deletes exactly what existed
  when the purge ran and nothing entered after it. If activities or workouts went, the derived load series is
  rebuilt; if synced rows went, every pull cursor of the user expires (the purge mark moves past every issued
  sequence number, so clients resync and drop their copies). Storage objects are removed after the commit, every
  object under `<user_id>/` in `activity-streams`, `activity-files` and `meal-photos` last written before the cutoff;
  `app.health_data_purges` keeps a failed removal pending for the next run.
- **Idempotent and in the writers' lock order.** It takes the user's change-feed row (`for update`, the lock
  `app.sync_begin()` takes) before it touches any row, like every sync writer and the tombstone purge, and changes
  the feed, the load series and the purge record only when rows actually change or the cutoff moves forward, so
  running it again with the same cutoff changes nothing.
- **Least privilege.** The worker has no `DELETE` on live health data (its delete policies on synced tables still
  allow expired tombstones only). It deletes only through two `SECURITY DEFINER` functions (owned by the migration
  role, worker-only `EXECUTE`, acting for the transaction's user only), which share the deletion above
  (no `EXECUTE` grant of its own):
  - `app.purge_health_data` (the worker's purge) refuses unless the consent was withdrawn throughout the 30 days
    before the cutoff (no grant active at the cutoff, latest withdrawal at least 30 days older) and the cutoff isn't
    in the future. Due users come from `app.due_health_data_purges`, which returns user IDs only; the worker re-checks
    under the consent lock, the purge record included, so two workers never log the same purge twice.
  - `app.replay_health_data_purge` (the replay's) applies a logged cutoff without consulting the consent rows: the
    event is the proof, written only after the check above under the consent lock, and a restored database can
    predate the withdrawal (a backup taken while the original grant was active, then a re-grant after the purge). It
    only refuses a cutoff in the future. It adds no power the worker lacks: the worker can already remove a whole
    account.
- **Replay** applies each user's latest logged cutoff after the consents, then checks Storage (its backup can differ
  from the database's) independently. A failure rejects the replay (exit 1, run it again). The consent replay also
  restores a withdrawn period the backup doesn't have: a restored grant from before the logged withdrawal that a
  later grant ended is withdrawn at that withdrawal's time, so a re-grant of the same version isn't a no-op that hides
  it. A purge event whose transaction never committed is still applied: the user's data was due anyway.

## Consequences

- **Owner setup before the PR that wires it into production merges:** set `PRIVACY_LOG_DB_PASSWORD` (owner) and
  `PRIVACY_LOG_APP_PASSWORD` (runtime role) in the production compose's environment in Dokploy (long random values
  without URL-reserved characters). A missing value stops the deploy, as for every other required variable. No new
  account, no new cost.
- **Recovery after a lost log volume:** restore the `privacy_log` database from its backup (`pg_dump` restores keep
  `privacy_log_instance`, so the binding matches again), then replay. Only if no backup exists does the owner decide
  to accept the loss; an operator then removes the binding as the migration role (`delete from
  app.privacy_log_binding`) and binds the new log by naming its identity to the replay
  (`PRIVACY_LOG_EXPECTED_INSTANCE`). Consent changes and deletions since the last
  backup of the log are then no longer protected against a restore of the main database.
- **The log has to be backed up itself**, off the Dokploy host, or losing the host loses the log. A nightly
  encrypted `pg_dump` of `privacy_log` goes with the other backups (06-deployment → Backups, task 5.2); until G1 there
  is no real data. The log is small (a few rows per user).
- **Weaker immutability than object lock:** the database owner could still disable the trigger. Only the one-shot
  provisioning holds the owner password; the API and the worker don't. The log is not reachable from outside the
  stack. If this ever needs WORM
  guarantees, option B can be added as a second sink without changing the event format.
- **An event can exist without its effect** (the request failed after the log write). Replay then applies it, which
  matches what the user asked for: a deletion request is honoured, the latest consent choice wins.
- **Log entries are personal data** (user IDs, consent choices, purge times; no profile or health data). They are
  kept as long as a backup that could bring the user back exists, plus the legal retention for consent records; the
  exact period is settled in the legal review (G1.5). The log's `consent_change` events (purpose, version, source,
  time) are already a pseudonymous consent record outside the purged tables, which is what issue #282 asks to keep
  for 3 years after a deletion; deleting expired entries needs the log's owner role (the runtime role can't), so that
  retention job belongs to #282.
