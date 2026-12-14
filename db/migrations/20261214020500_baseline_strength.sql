-- Exercise library (task 2.1): ownership, RLS, grants and triggers of app.exercises and app.exercise_translations.
-- Global exercises (owner_user_id null) are readable by every signed-in user and written only by migrations (the
-- seed is the exercise library baseline); custom exercises are their owner's alone.

-- app.exercises ------------------------------------------------------------------------------------------------------

alter table app.exercises enable row level security;
alter table app.exercises force row level security;
create policy read_library on app.exercises for select to enduva_api, enduva_worker
  using (owner_user_id is null);
create policy own_rows on app.exercises for all to enduva_api, enduva_worker
  using (owner_user_id = (select app.current_user_id()))
  with check (owner_user_id = (select app.current_user_id()));

create trigger set_updated_at before update on app.exercises
  for each row execute function app.set_updated_at();

-- The API never supplies source, slug or source_id: a new row is `custom`, and the owner check requires its owner.
grant select,
  insert (owner_user_id, type, equipment, primary_muscles, secondary_muscles, mechanic, force),
  update (type, equipment, primary_muscles, secondary_muscles, mechanic, force),
  delete
  on app.exercises to enduva_api;
grant select on app.exercises to enduva_worker;

-- app.exercise_translations: visible with their exercise, writable only for the caller's own exercises ---------------

alter table app.exercise_translations enable row level security;
alter table app.exercise_translations force row level security;
create policy read_visible on app.exercise_translations for select to enduva_api, enduva_worker
  using (exists (
    select from app.exercises e
    where e.id = exercise_id and (e.owner_user_id is null or e.owner_user_id = (select app.current_user_id()))
  ));
create policy own_rows on app.exercise_translations for all to enduva_api, enduva_worker
  using (exists (
    select from app.exercises e where e.id = exercise_id and e.owner_user_id = (select app.current_user_id())
  ))
  with check (exists (
    select from app.exercises e where e.id = exercise_id and e.owner_user_id = (select app.current_user_id())
  ));

grant select,
  insert (exercise_id, locale, name, aliases, instructions),
  update (name, aliases, instructions),
  delete
  on app.exercise_translations to enduva_api;
grant select on app.exercise_translations to enduva_worker;

-- Strength training (task 2.2): ownership, RLS, grants and triggers of the synced entities routine_folder, routine,
-- workout, workout_exercise and workout_set (ADR-0004). Each table follows the synced-table
-- checklist (packages/db/README.md → Synced tables).
--
-- The API writes every client-supplied column through the sync push; the database sets the feed columns. A delete
-- sets deleted_at; only the worker's purge removes rows. A child may move to another parent of the same user (the
-- composite foreign keys).

-- app.routine_folders -------------------------------------------------------------------------------------------------

alter table app.routine_folders enable row level security;
alter table app.routine_folders force row level security;
create policy own_rows on app.routine_folders for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy worker_purge_scan on app.routine_folders for select to enduva_worker
  using ((select app.current_user_id()) is null and deleted_at < (select app.sync_retention_cutoff()));
create policy delete_expired_only on app.routine_folders as restrictive for delete to enduva_worker
  using (deleted_at < (select app.sync_retention_cutoff()));

create trigger sync_stamp before insert or update on app.routine_folders
  for each row execute function app.sync_stamp();

grant select,
  insert (id, user_id, name, sort_order),
  update (name, sort_order, deleted_at)
  on app.routine_folders to enduva_api;
grant select, delete on app.routine_folders to enduva_worker;

-- app.routines --------------------------------------------------------------------------------------------------------

alter table app.routines enable row level security;
alter table app.routines force row level security;
create policy own_rows on app.routines for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy worker_purge_scan on app.routines for select to enduva_worker
  using ((select app.current_user_id()) is null and deleted_at < (select app.sync_retention_cutoff()));
create policy delete_expired_only on app.routines as restrictive for delete to enduva_worker
  using (deleted_at < (select app.sync_retention_cutoff()));

create trigger sync_stamp before insert or update on app.routines
  for each row execute function app.sync_stamp();

grant select,
  insert (id, user_id, folder_id, name, notes, sort_order, exercises),
  update (folder_id, name, notes, sort_order, exercises, deleted_at)
  on app.routines to enduva_api;
grant select, delete on app.routines to enduva_worker;

-- app.workouts --------------------------------------------------------------------------------------------------------

alter table app.workouts enable row level security;
alter table app.workouts force row level security;
create policy own_rows on app.workouts for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy worker_purge_scan on app.workouts for select to enduva_worker
  using ((select app.current_user_id()) is null and deleted_at < (select app.sync_retention_cutoff()));
create policy delete_expired_only on app.workouts as restrictive for delete to enduva_worker
  using (deleted_at < (select app.sync_retention_cutoff()));

create trigger sync_stamp before insert or update on app.workouts
  for each row execute function app.sync_stamp();

grant select,
  insert (id, user_id, routine_id, title, started_at, ended_at, time_zone, notes, source, recording_mode,
    healthkit_save_owner, healthkit_status, healthkit_workout_uuid, avg_heart_rate, max_heart_rate, energy_kcal, rpe),
  update (routine_id, title, started_at, ended_at, time_zone, notes, source, recording_mode, healthkit_save_owner,
    healthkit_status, healthkit_workout_uuid, avg_heart_rate, max_heart_rate, energy_kcal, rpe, deleted_at)
  on app.workouts to enduva_api;
grant select, delete on app.workouts to enduva_worker;

-- app.workout_exercises -----------------------------------------------------------------------------------------------

alter table app.workout_exercises enable row level security;
alter table app.workout_exercises force row level security;
create policy own_rows on app.workout_exercises for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy worker_purge_scan on app.workout_exercises for select to enduva_worker
  using ((select app.current_user_id()) is null and deleted_at < (select app.sync_retention_cutoff()));
create policy delete_expired_only on app.workout_exercises as restrictive for delete to enduva_worker
  using (deleted_at < (select app.sync_retention_cutoff()));

create trigger sync_stamp before insert or update on app.workout_exercises
  for each row execute function app.sync_stamp();

grant select,
  insert (id, user_id, workout_id, exercise_id, sort_order, superset_group, notes),
  update (workout_id, exercise_id, sort_order, superset_group, notes, deleted_at)
  on app.workout_exercises to enduva_api;
grant select, delete on app.workout_exercises to enduva_worker;

-- app.workout_sets ----------------------------------------------------------------------------------------------------

alter table app.workout_sets enable row level security;
alter table app.workout_sets force row level security;
create policy own_rows on app.workout_sets for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy worker_purge_scan on app.workout_sets for select to enduva_worker
  using ((select app.current_user_id()) is null and deleted_at < (select app.sync_retention_cutoff()));
create policy delete_expired_only on app.workout_sets as restrictive for delete to enduva_worker
  using (deleted_at < (select app.sync_retention_cutoff()));

create trigger sync_stamp before insert or update on app.workout_sets
  for each row execute function app.sync_stamp();

grant select,
  insert (id, user_id, workout_exercise_id, sort_order, kind, weight_kg, reps, duration_s, distance_m, rpe,
    rir, completed_at),
  update (workout_exercise_id, sort_order, kind, weight_kg, reps, duration_s, distance_m, rpe, rir, completed_at,
    deleted_at)
  on app.workout_sets to enduva_api;
grant select, delete on app.workout_sets to enduva_worker;

-- Strength sessions in the training load (task 2.12, ADR-0006): ownership, RLS and grants of app.workout_load.

-- app.workout_load: derived, written wherever a workout is written (API) and by the recompute job ------------------

alter table app.workout_load enable row level security;
alter table app.workout_load force row level security;
create policy own_rows on app.workout_load for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

-- The row goes with its workout (the purge's cascade) or the account; nobody deletes it directly.
grant select,
  insert (workout_id, user_id, load_value, method, intensity_factor, workout_version, local_date, computed_at),
  update (load_value, method, intensity_factor, workout_version, local_date, computed_at)
  on app.workout_load to enduva_api, enduva_worker;

-- Strength sessions in the training load (task 2.12, ADR-0006): a marker per user whose missing workout loads the
-- recompute job still has to compute (a backfill). A migration that changes how loads are computed adds markers; no
-- runtime role does.

alter table app.workout_load_backfill enable row level security;
alter table app.workout_load_backfill force row level security;
create policy own_rows on app.workout_load_backfill for all to enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
-- Acting for no user, the worker finds the users still to backfill, then works each in their own transaction.
create policy worker_backfill_scan on app.workout_load_backfill for select to enduva_worker
  using ((select app.current_user_id()) is null);

grant select, delete on app.workout_load_backfill to enduva_worker;

-- Hevy sync (#293): ownership, RLS and grants of app.hevy_connections, the `hevy-sync` job queue and the function
-- that queues a user's sync.
--
-- Flow: `PUT /v1/integrations/hevy` (API) checks the user's Hevy API key with Hevy, encrypts it, upserts the row and
-- queues a sync through app.queue_hevy_sync(). The worker's `hevy-sync` job imports the user's workouts and records
-- the outcome on the row. `DELETE /v1/integrations/hevy` deletes the row; account deletion takes it with the profile
-- cascade. The data export lists the row without the key and the webhook token hash (src/data-export in apps/api).

-- Ownership and RLS -----------------------------------------------------------------------------------------------

alter table app.hevy_connections enable row level security;
alter table app.hevy_connections force row level security;

create policy own_rows on app.hevy_connections for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

-- No policy for the worker acting for no user: it reads a connection (with the key's ciphertext) only for that
-- connection's user. The periodic poll (#293) gets the due user ids through a SECURITY DEFINER function instead.

create trigger set_updated_at before update on app.hevy_connections
  for each row execute function app.set_updated_at();

-- Grants ----------------------------------------------------------------------------------------------------------
--
-- The API connects (an upsert needs select for the conflict check), replaces the key or the webhook token, and
-- disconnects. The worker records each sync's progress and outcome.

grant select, insert (user_id, api_key_ciphertext, webhook_token_hash),
  update (api_key_ciphertext, webhook_token_hash, sync_error), delete on app.hevy_connections to enduva_api;
grant select, update (imported_at, synced_at, events_since, sync_error) on app.hevy_connections to enduva_worker;

-- Job queue -------------------------------------------------------------------------------------------------------
--
-- One job per user and state (`stately`, singleton key = user id): a sync queued while another runs waits for it, and
-- more requests meanwhile (webhooks, the poll, a reconnect) add nothing. Retries for Hevy being down or rate-limiting
-- us: 3, a minute apart and doubling. A job may run 30 minutes: an initial import pages through every workout.

select pgboss.create_queue('hevy-sync',
  '{"policy": "stately", "retryLimit": 3, "retryDelay": 60, "retryBackoff": true, "expireInSeconds": 1800}');

-- Hevy sync (#293): ownership, RLS and grants of the import's mapping tables, and what the `hevy-sync` job writes.
--
--
-- The job (src/hevy/sync.ts in apps/api) creates and updates the user's workouts with their exercises and sets, the
-- way the sync push does: app.sync_begin() first, the stamp trigger sets version and change_seq, a delete leaves
-- tombstones. Hevy exercises without a library counterpart become the user's custom exercises. Both mapping tables go
-- with the account (profile cascade) and are exported.

-- Ownership and RLS -----------------------------------------------------------------------------------------------

alter table app.hevy_workouts enable row level security;
alter table app.hevy_workouts force row level security;
create policy own_rows on app.hevy_workouts for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create trigger set_updated_at before update on app.hevy_workouts
  for each row execute function app.set_updated_at();

alter table app.hevy_exercises enable row level security;
alter table app.hevy_exercises force row level security;
create policy own_rows on app.hevy_exercises for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create trigger set_updated_at before update on app.hevy_exercises
  for each row execute function app.set_updated_at();

-- Grants ----------------------------------------------------------------------------------------------------------

grant select, insert (user_id, hevy_workout_id, workout_id, hevy_updated_at), update (workout_id, hevy_updated_at)
  on app.hevy_workouts to enduva_worker;
grant select, insert (user_id, template_id, exercise_id), update (exercise_id) on app.hevy_exercises to enduva_worker;

-- The workout columns an import sets; the HealthKit, heart-rate, energy and session-RPE columns stay the device's.
grant insert (id, user_id, title, started_at, ended_at, time_zone, notes, source, recording_mode, healthkit_save_owner),
  update (title, started_at, ended_at, notes, deleted_at)
  on app.workouts to enduva_worker;
-- An updated Hevy workout replaces its exercises and sets: the old ones become tombstones.
grant insert (id, user_id, workout_id, exercise_id, sort_order, superset_group, notes), update (deleted_at)
  on app.workout_exercises to enduva_worker;
grant insert (id, user_id, workout_exercise_id, sort_order, kind, weight_kg, reps, duration_s, distance_m, rpe,
              completed_at),
  update (deleted_at)
  on app.workout_sets to enduva_worker;
-- Custom exercises for Hevy exercises the library lacks.
grant insert (owner_user_id, type, equipment, primary_muscles, secondary_muscles) on app.exercises to enduva_worker;
grant insert (exercise_id, locale, name) on app.exercise_translations to enduva_worker;

-- Hevy routine import (#487): ownership, RLS and grants of the routine mapping table, and what the import writes.
--
--
-- The import runs in the API on the user's request (POST /v1/integrations/hevy/routines/import, src/hevy/routines.ts
-- in apps/api), not in the worker: it creates and updates the user's routines through the grants the routine editor
-- already has, and maps Hevy exercises through app.hevy_exercises like the workout import, creating custom exercises
-- for those the library lacks. The mapping goes with the account (profile cascade) and is exported.

alter table app.hevy_routines enable row level security;
alter table app.hevy_routines force row level security;
create policy own_rows on app.hevy_routines for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create trigger set_updated_at before update on app.hevy_routines
  for each row execute function app.set_updated_at();

grant select, insert (user_id, hevy_routine_id, routine_id, routine_version, hevy_updated_at),
  update (routine_id, routine_version, hevy_updated_at)
  on app.hevy_routines to enduva_api;
-- The data export reads every table of the user as the worker.
grant select on app.hevy_routines to enduva_worker;
grant select, insert (user_id, template_id, exercise_id), update (exercise_id) on app.hevy_exercises to enduva_api;

-- Queueing --------------------------------------------------------------------------------------------------------
--
-- The API role has no access to the `pgboss` schema. This function inserts the caller's `hevy-sync` job the way
-- pg-boss 12.40.0's own send() does (plans.js insertJobs, as app.submit_activity_import() does), with `{userId,
-- connectionGeneration}` as data (`userId` is what the account deletion uses to clear a deleted user's jobs). The
-- generation is the webhook token's hash, which changes on every connect (#454): the singleton key is user and
-- generation, so an old waiting job can't suppress a reconnect, and the worker discards jobs of a replaced one. Only for a
-- user with a connection; a job already waiting is enough (`on conflict do nothing` on the stately index). Returns
-- whether it queued one. A pg-boss upgrade that changes the job table re-checks this function in the same PR.
--
-- Owned by enduva_definer, which may insert into pgboss.job and read pgboss.queue (the job queue's baseline); SECURITY
-- DEFINER with the safe search path and schema-qualified operators. enduva_definer bypasses RLS, so the function
-- filters on app.current_user_id() itself.

grant select on app.hevy_connections to enduva_definer;
-- `for key share` on a profile needs UPDATE on one of its columns; the health-data purge writes the height.
grant update (height_cm) on app.profiles to enduva_definer;

set role enduva_definer;

create function app.queue_hevy_sync() returns pg_catalog.bool
  language sql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
    with inserted as (
      insert into pgboss.job (name, data, priority, singleton_key, start_after, created_on, expire_seconds,
                              deletion_seconds, keep_until, retry_limit, retry_delay, retry_backoff, retry_delay_max,
                              policy, dead_letter, heartbeat_seconds)
      select q.name, pg_catalog.jsonb_build_object(
               'userId', c.user_id::pg_catalog.text, 'connectionGeneration', c.webhook_token_hash
             ), 0,
             c.user_id::pg_catalog.text operator(pg_catalog.||) ':' operator(pg_catalog.||) c.webhook_token_hash,
             pgboss.job_now(), pgboss.job_now(), q.expire_seconds, q.deletion_seconds,
             pgboss.job_now() operator(pg_catalog.+) pg_catalog.make_interval(secs => q.retention_seconds),
             q.retry_limit, q.retry_delay, q.retry_backoff, q.retry_delay_max, q.policy, q.dead_letter,
             q.heartbeat_seconds
      from app.hevy_connections c
      cross join pgboss.queue q
      where c.user_id operator(pg_catalog.=) app.current_user_id()
        and q.name operator(pg_catalog.=) 'hevy-sync'
      on conflict do nothing
      returning 1
    )
    select exists (select from inserted)
  $$;

revoke all on function app.queue_hevy_sync() from public;
grant execute on function app.queue_hevy_sync() to enduva_api;

-- Hevy webhook and poll (#293).
--
-- Hevy calls `POST /v1/integrations/hevy/webhook/{webhookId}` with the Authorization header value the user entered in
-- Hevy's developer settings when they log a workout. The request carries no user session, so the API (acting for no
-- user, withPublicApiTx) queues the connection's sync through app.queue_hevy_webhook_sync(). The job fetches what
-- changed from Hevy itself; the webhook's body is never trusted. The worker's periodic poll queues the syncs that are
-- due through app.queue_due_hevy_syncs(), since the worker has no cross-user read of app.hevy_connections.
--
-- Owned by enduva_definer, like app.queue_hevy_sync(): both write pgboss.job and bypass RLS, so they select the
-- connections themselves and return nothing else.
--
-- Both insert the job the way app.queue_hevy_sync() does (pg-boss 12.40.0 plans.js insertJobs, the same data
-- and singleton key; a job already waiting is enough), in the same statement that finds the connection. That
-- statement takes `for key share` on the user's profile, never a lock on the connection row, which a running sync
-- holds during its Hevy calls: the webhook must answer Hevy within 5 seconds. The profile lock orders the insert with
-- the account purge, which clears the user's jobs and deletes the profile in one transaction: a purge that committed
-- first leaves no profile to find, and one that comes later waits for this statement's commit, and its completion
-- check then sees the job and purges again (src/account-deletion in apps/api).

-- Queues the `hevy-sync` job of the connection with this webhook id and token hash (the SHA-256 of the presented
-- token, so comparing digests leaks nothing about the token). Returns whether the webhook id and token matched. A
-- token replaced while this statement runs may still queue one sync, which the sync's own checks then fence.
create function app.queue_hevy_webhook_sync(p_webhook_id pg_catalog.uuid, p_token_hash pg_catalog.text)
  returns pg_catalog.bool
  language sql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
    with connection as (
      select c.user_id, c.webhook_token_hash from app.hevy_connections c
      join app.profiles p on p.user_id operator(pg_catalog.=) c.user_id
      where c.webhook_id operator(pg_catalog.=) p_webhook_id
        and c.webhook_token_hash operator(pg_catalog.=) p_token_hash
      for key share of p
    ), inserted as (
      insert into pgboss.job (name, data, priority, singleton_key, start_after, created_on, expire_seconds,
                              deletion_seconds, keep_until, retry_limit, retry_delay, retry_backoff, retry_delay_max,
                              policy, dead_letter, heartbeat_seconds)
      select q.name, pg_catalog.jsonb_build_object(
               'userId', c.user_id::pg_catalog.text, 'connectionGeneration', c.webhook_token_hash
             ), 0,
             c.user_id::pg_catalog.text operator(pg_catalog.||) ':' operator(pg_catalog.||) c.webhook_token_hash,
             pgboss.job_now(), pgboss.job_now(), q.expire_seconds, q.deletion_seconds,
             pgboss.job_now() operator(pg_catalog.+) pg_catalog.make_interval(secs => q.retention_seconds),
             q.retry_limit, q.retry_delay, q.retry_backoff, q.retry_delay_max, q.policy, q.dead_letter,
             q.heartbeat_seconds
      from connection c
      cross join pgboss.queue q
      where q.name operator(pg_catalog.=) 'hevy-sync'
      on conflict do nothing
      returning 1
    )
    select exists (select from connection)
  $$;

-- Queues the syncs that are due, for the worker's poll, and returns those users (queued now or already waiting): at
-- most `p_limit` connections whose key Hevy hasn't refused, never synced or not for `p_max_age_hours`, of an account
-- with an active `health_data` consent and no deletion request. Without the consent the job does nothing and leaves
-- `synced_at` alone, so such connections are left out; otherwise they would fill every batch ahead of the connections
-- that can sync. Least recently synced first.
create function app.queue_due_hevy_syncs(p_max_age_hours pg_catalog.int4, p_limit pg_catalog.int4)
  returns setof pg_catalog.uuid
  language sql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
    with due as (
      select c.user_id, c.webhook_token_hash from app.hevy_connections c
      join app.profiles p on p.user_id operator(pg_catalog.=) c.user_id
      where c.sync_error is distinct from 'invalid_key'
        and (c.synced_at is null
             or c.synced_at operator(pg_catalog.<)
                (pg_catalog.now() operator(pg_catalog.-) pg_catalog.make_interval(hours => p_max_age_hours)))
        and exists (select from app.consents k
                    where k.user_id operator(pg_catalog.=) c.user_id
                      and k.purpose operator(pg_catalog.=) 'health_data'
                      and k.revoked_at is null)
        and not exists (select from app.account_deletions d where d.user_id operator(pg_catalog.=) c.user_id)
      order by c.synced_at nulls first, c.user_id
      limit p_limit
      for key share of p
    ), inserted as (
      insert into pgboss.job (name, data, priority, singleton_key, start_after, created_on, expire_seconds,
                              deletion_seconds, keep_until, retry_limit, retry_delay, retry_backoff, retry_delay_max,
                              policy, dead_letter, heartbeat_seconds)
      select q.name, pg_catalog.jsonb_build_object(
               'userId', d.user_id::pg_catalog.text, 'connectionGeneration', d.webhook_token_hash
             ), 0,
             d.user_id::pg_catalog.text operator(pg_catalog.||) ':' operator(pg_catalog.||) d.webhook_token_hash,
             pgboss.job_now(), pgboss.job_now(), q.expire_seconds, q.deletion_seconds,
             pgboss.job_now() operator(pg_catalog.+) pg_catalog.make_interval(secs => q.retention_seconds),
             q.retry_limit, q.retry_delay, q.retry_backoff, q.retry_delay_max, q.policy, q.dead_letter,
             q.heartbeat_seconds
      from due d
      cross join pgboss.queue q
      where q.name operator(pg_catalog.=) 'hevy-sync'
      on conflict do nothing
      returning 1
    )
    select user_id from due
  $$;

revoke all on function app.queue_hevy_webhook_sync(pg_catalog.uuid, pg_catalog.text) from public;
revoke all on function app.queue_due_hevy_syncs(pg_catalog.int4, pg_catalog.int4) from public;
grant execute on function app.queue_hevy_webhook_sync(pg_catalog.uuid, pg_catalog.text) to enduva_api;
grant execute on function app.queue_due_hevy_syncs(pg_catalog.int4, pg_catalog.int4) to enduva_worker;

set role enduva_owner;
