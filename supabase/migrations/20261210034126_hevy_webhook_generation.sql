-- Hevy sync generation (#454). Reuse the token hash, which changes on every connect.
-- Connect, webhook and poll deduplicate per user and generation so an old waiting job cannot suppress a reconnect.
-- Keep the existing postgres ownership: these SECURITY DEFINER functions write to pgboss and look up profiles
-- or connections across RLS boundaries. Each keeps its existing restricted EXECUTE grant.
-- The webhook reads the generation in the statement that validates the token and locks only the profile.
-- The worker discards jobs for a replaced generation.

create or replace function app.queue_hevy_sync() returns pg_catalog.bool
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

create or replace function app.queue_hevy_webhook_sync(p_webhook_id pg_catalog.uuid, p_token_hash pg_catalog.text)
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
create or replace function app.queue_due_hevy_syncs(p_max_age_hours pg_catalog.int4, p_limit pg_catalog.int4)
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
