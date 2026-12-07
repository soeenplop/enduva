-- Hevy webhook and poll (#293). Hand-written.
--
-- Hevy calls `POST /v1/integrations/hevy/webhook/{webhookId}` with the Authorization header value the user entered in
-- Hevy's developer settings when they log a workout. The request carries no user session, so the API (acting for no
-- user, withPublicApiTx) queues the connection's sync through app.queue_hevy_webhook_sync(). The job fetches what
-- changed from Hevy itself; the webhook's body is never trusted. The worker's periodic poll gets the users whose sync
-- is due through app.due_hevy_syncs(), since the worker has no cross-user read of app.hevy_connections.
--
-- Owned by the migration role (postgres), like app.queue_hevy_sync(): the queueing writes pgboss.job, and postgres
-- bypasses RLS, so both functions select the connections themselves and return nothing else.

-- Queues the `hevy-sync` job of the connection with this webhook id and token hash (the SHA-256 of the presented
-- token, so comparing digests leaks nothing about the token), like app.queue_hevy_sync() (pg-boss 12.40.0 plans.js
-- insertJobs, `{userId}` as data, the user id as singleton key; a job already waiting is enough). Check and insert are
-- one statement, and `for share` re-checks the row a concurrent new token or disconnect changed, so an old token never
-- queues a sync for the renewed connection. Returns whether the webhook id and token matched.
create function app.queue_hevy_webhook_sync(p_webhook_id pg_catalog.uuid, p_token_hash pg_catalog.text)
  returns pg_catalog.bool
  language sql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
    with connection as (
      select c.user_id from app.hevy_connections c
      where c.webhook_id operator(pg_catalog.=) p_webhook_id
        and c.webhook_token_hash operator(pg_catalog.=) p_token_hash
      for share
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

-- The users whose sync is due, for the worker's poll: a connection whose key Hevy hasn't refused, never synced or not
-- for `p_max_age_hours`, of a user with an active `health_data` consent. Without the consent the job does nothing and
-- leaves `synced_at` alone, so such connections are left out here; otherwise they would fill every batch ahead of the
-- connections that can sync. Least recently synced first.
create function app.due_hevy_syncs(p_max_age_hours pg_catalog.int4, p_limit pg_catalog.int4)
  returns setof pg_catalog.uuid
  language sql
  stable
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select c.user_id from app.hevy_connections c
    where c.sync_error is distinct from 'invalid_key'
      and (c.synced_at is null
           or c.synced_at operator(pg_catalog.<)
              (pg_catalog.now() operator(pg_catalog.-) pg_catalog.make_interval(hours => p_max_age_hours)))
      and exists (select from app.consents k
                  where k.user_id operator(pg_catalog.=) c.user_id
                    and k.purpose operator(pg_catalog.=) 'health_data'
                    and k.revoked_at is null)
    order by c.synced_at nulls first, c.user_id
    limit p_limit
  $$;

revoke all on function app.queue_hevy_webhook_sync(pg_catalog.uuid, pg_catalog.text) from public;
revoke all on function app.due_hevy_syncs(pg_catalog.int4, pg_catalog.int4) from public;
grant execute on function app.queue_hevy_webhook_sync(pg_catalog.uuid, pg_catalog.text) to enduva_api;
grant execute on function app.due_hevy_syncs(pg_catalog.int4, pg_catalog.int4) to enduva_worker;
