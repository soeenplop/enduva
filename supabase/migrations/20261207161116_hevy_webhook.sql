-- Hevy webhook (#293): Hevy calls `POST /v1/integrations/hevy/webhook/{webhookId}` with the Authorization header value
-- the user entered in Hevy's developer settings when they log a workout. The request carries no user session, so the
-- API (acting for no user, withPublicApiTx) reads the connection through these two functions: the stored token hash
-- for the webhook id, which the API compares in constant time, and then the user's `hevy-sync` job. The job fetches
-- what changed from Hevy itself; the webhook's body is never trusted.
--
-- Owned by the migration role (postgres), like app.queue_hevy_sync(): the queueing writes pgboss.job, and postgres
-- bypasses RLS, so both functions look the connection up by webhook id themselves and return nothing else.

create function app.hevy_webhook_token_hash(p_webhook_id pg_catalog.uuid) returns pg_catalog.text
  language sql
  stable
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select c.webhook_token_hash from app.hevy_connections c
    where c.webhook_id operator(pg_catalog.=) p_webhook_id
  $$;

-- Queues the connection's `hevy-sync` job like app.queue_hevy_sync() (pg-boss 12.40.0 plans.js insertJobs, `{userId}`
-- as data, the user id as singleton key; a job already waiting is enough). Returns whether it queued one.
create function app.queue_hevy_webhook_sync(p_webhook_id pg_catalog.uuid) returns pg_catalog.bool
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
      where c.webhook_id operator(pg_catalog.=) p_webhook_id
        and q.name operator(pg_catalog.=) 'hevy-sync'
      on conflict do nothing
      returning 1
    )
    select exists (select from inserted)
  $$;

revoke all on function app.hevy_webhook_token_hash(pg_catalog.uuid) from public;
revoke all on function app.queue_hevy_webhook_sync(pg_catalog.uuid) from public;
grant execute on function app.hevy_webhook_token_hash(pg_catalog.uuid) to enduva_api;
grant execute on function app.queue_hevy_webhook_sync(pg_catalog.uuid) to enduva_api;
