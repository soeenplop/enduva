-- File imports (task 1.4a, ADR-0003 → File import): ownership, RLS and grants of app.activity_imports, the private
-- `activity-files` bucket, the `activity-import` job queue and the function that enqueues an import. Hand-written.
--
-- Flow: `POST /v1/activity-imports` (API) inserts an `awaiting_upload` row and hands out a signed upload URL for
-- `activity-files/<user_id>/<id>`. After the upload, `POST /v1/activity-imports/{id}/submit` sets the row `queued` and
-- calls app.enqueue_activity_import() in the same transaction, so a queued import always has its job and a job never
-- runs for an import that didn't commit. The worker parses the file and records the outcome.

-- Ownership and RLS -----------------------------------------------------------------------------------------------

alter table app.activity_imports owner to enduva_owner;
alter table app.activity_imports enable row level security;
alter table app.activity_imports force row level security;
create policy own_rows on app.activity_imports for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

create trigger set_updated_at before update on app.activity_imports
  for each row execute function app.set_updated_at();

-- Grants ----------------------------------------------------------------------------------------------------------
--
-- The API creates an import and submits it (`awaiting_upload` → `queued`); the worker records the outcome. Rows go
-- with the account (profile cascade).

grant select, insert (user_id, time_zone), update (status) on app.activity_imports to enduva_api;
grant select, update (status, format, error, activity_id, duplicate) on app.activity_imports to enduva_worker;

-- Storage ---------------------------------------------------------------------------------------------------------
--
-- Original files, `<user_id>/<import_id>`. Private with no Storage policy, like every bucket: clients only write
-- through a short-lived signed upload URL for one path, and the export and account deletion find the objects under
-- `<user_id>/`. Storage itself refuses objects over the import limit (ACTIVITY_IMPORT_MAX_BYTES, 16 MiB). No MIME
-- allowlist: browsers send FIT files with arbitrary types, so the worker sniffs the format from the content.

insert into storage.buckets (id, name, public, file_size_limit)
  values ('activity-files', 'activity-files', false, 16777216)
  on conflict (id) do nothing;

-- Job queue -------------------------------------------------------------------------------------------------------
--
-- Two retries 30 s apart (doubling) for transient failures (Storage, database); a file's own error isn't retried, the
-- job completes with the import marked `failed`. A job may run 5 minutes: a parse takes at most 30 s.

select pgboss.create_queue('activity-import',
  '{"policy": "standard", "retryLimit": 2, "retryDelay": 30, "retryBackoff": true, "expireInSeconds": 300}');

-- Enqueueing ------------------------------------------------------------------------------------------------------
--
-- The API role has no access to the `pgboss` schema. This function inserts the job of one of the caller's `queued`
-- imports, the way pg-boss 12.40.0's own send() does (plans.js insertJobs: the queue's retry, expiry and retention
-- settings, `start_after` now), with `{userId, importId}` as data; `userId` is what the account deletion uses to
-- clear a deleted user's jobs. It returns whether a job was inserted: false if the import isn't the caller's or
-- isn't `queued`. A pg-boss upgrade that changes the job table re-checks this function in the same PR (the
-- activity-import e2e test runs a job through the worker).
--
-- Owned by the migration role (postgres), like app.auth_session_active(), because pgboss belongs to it; SECURITY
-- DEFINER with the same safe search path and schema-qualified operators. postgres bypasses RLS, so the function
-- filters on app.current_user_id() itself.

create function app.enqueue_activity_import(import_id pg_catalog.uuid) returns pg_catalog.bool
  language sql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
    with inserted as (
      insert into pgboss.job (name, data, priority, start_after, created_on, expire_seconds, deletion_seconds,
                              keep_until, retry_limit, retry_delay, retry_backoff, retry_delay_max, policy,
                              dead_letter, heartbeat_seconds)
      select q.name,
             pg_catalog.jsonb_build_object('userId', i.user_id::pg_catalog.text, 'importId', i.id::pg_catalog.text),
             0, pgboss.job_now(), pgboss.job_now(), q.expire_seconds, q.deletion_seconds,
             pgboss.job_now() operator(pg_catalog.+) pg_catalog.make_interval(secs => q.retention_seconds),
             q.retry_limit, q.retry_delay, q.retry_backoff, q.retry_delay_max, q.policy, q.dead_letter,
             q.heartbeat_seconds
      from app.activity_imports i
      cross join pgboss.queue q
      where q.name operator(pg_catalog.=) 'activity-import'
        and i.id operator(pg_catalog.=) import_id
        and i.user_id operator(pg_catalog.=) app.current_user_id()
        and i.status operator(pg_catalog.=) 'queued'
      returning 1
    )
    select exists (select from inserted)
  $$;

revoke all on function app.enqueue_activity_import(pg_catalog.uuid) from public;
grant execute on function app.enqueue_activity_import(pg_catalog.uuid) to enduva_api;
