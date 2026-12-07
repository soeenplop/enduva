-- Hevy sync (#293): ownership, RLS and grants of app.hevy_connections, the `hevy-sync` job queue and the function
-- that queues a user's sync. Hand-written.
--
-- Flow: `PUT /v1/integrations/hevy` (API) checks the user's Hevy API key with Hevy, encrypts it, upserts the row and
-- queues a sync through app.queue_hevy_sync(). The worker's `hevy-sync` job imports the user's workouts and records
-- the outcome on the row. `DELETE /v1/integrations/hevy` deletes the row; account deletion takes it with the profile
-- cascade. The data export lists the row without the key and the webhook token hash (src/data-export in apps/api).

-- Ownership and RLS -----------------------------------------------------------------------------------------------

alter table app.hevy_connections owner to enduva_owner;
alter table app.hevy_connections enable row level security;
alter table app.hevy_connections force row level security;

create policy own_rows on app.hevy_connections for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

-- The worker's periodic poll, acting for no user, lists the connected users to queue their syncs.
create policy worker_poll_scan on app.hevy_connections for select to enduva_worker
  using ((select app.current_user_id()) is null);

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

-- Queueing --------------------------------------------------------------------------------------------------------
--
-- The API role has no access to the `pgboss` schema. This function inserts the caller's `hevy-sync` job the way
-- pg-boss 12.40.0's own send() does (plans.js insertJobs, as app.submit_activity_import() does), with `{userId}` as
-- data (what the account deletion uses to clear a deleted user's jobs) and the user id as singleton key. Only for a
-- user with a connection; a job already waiting is enough (`on conflict do nothing` on the stately index). Returns
-- whether it queued one. A pg-boss upgrade that changes the job table re-checks this function in the same PR.
--
-- Owned by the migration role (postgres), because pgboss belongs to it; SECURITY DEFINER with a safe search path and
-- schema-qualified operators. postgres bypasses RLS, so the function filters on app.current_user_id() itself.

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
      select q.name, pg_catalog.jsonb_build_object('userId', c.user_id::pg_catalog.text), 0,
             c.user_id::pg_catalog.text, pgboss.job_now(), pgboss.job_now(), q.expire_seconds, q.deletion_seconds,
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
