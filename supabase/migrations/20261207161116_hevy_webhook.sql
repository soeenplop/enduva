-- Hevy webhook and poll (#293). Hand-written.
--
-- Hevy calls `POST /v1/integrations/hevy/webhook/{webhookId}` with the Authorization header value the user entered in
-- Hevy's developer settings when they log a workout. The request carries no user session, so the API (acting for no
-- user, withPublicApiTx) queues the connection's sync through app.queue_hevy_webhook_sync(). The job fetches what
-- changed from Hevy itself; the webhook's body is never trusted. The worker's periodic poll queues the syncs that are
-- due through app.queue_due_hevy_syncs(), since the worker has no cross-user read of app.hevy_connections.
--
-- Owned by the migration role (postgres), like app.queue_hevy_sync(): the queueing writes pgboss.job, and postgres
-- bypasses RLS, so both functions select the connections themselves and return nothing else.
--
-- Both insert the job the way app.queue_hevy_sync() does (pg-boss 12.40.0 plans.js insertJobs, `{userId}` as data, the
-- user id as singleton key; a job already waiting is enough), in the same statement that finds the connection. That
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
      select c.user_id from app.hevy_connections c
      join app.profiles p on p.user_id operator(pg_catalog.=) c.user_id
      where c.webhook_id operator(pg_catalog.=) p_webhook_id
        and c.webhook_token_hash operator(pg_catalog.=) p_token_hash
      for key share of p
    ), inserted as (
      insert into pgboss.job (name, data, priority, singleton_key, start_after, created_on, expire_seconds,
                              deletion_seconds, keep_until, retry_limit, retry_delay, retry_backoff, retry_delay_max,
                              policy, dead_letter, heartbeat_seconds)
      select q.name, pg_catalog.jsonb_build_object('userId', c.user_id::pg_catalog.text), 0,
             c.user_id::pg_catalog.text, pgboss.job_now(), pgboss.job_now(), q.expire_seconds, q.deletion_seconds,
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
      select c.user_id from app.hevy_connections c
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
      select q.name, pg_catalog.jsonb_build_object('userId', d.user_id::pg_catalog.text), 0,
             d.user_id::pg_catalog.text, pgboss.job_now(), pgboss.job_now(), q.expire_seconds, q.deletion_seconds,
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
