-- Activities (task 1.1): ownership, RLS, grants and triggers of app.activities (a synced entity, ADR-0004) and
-- app.activity_streams (ADR-0003).

-- app.activities: the synced-table checklist (packages/db/README.md → Synced tables) ---------------------------------

alter table app.activities enable row level security;
alter table app.activities force row level security;
create policy own_rows on app.activities for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy worker_purge_scan on app.activities for select to enduva_worker
  using ((select app.current_user_id()) is null and deleted_at < (select app.sync_retention_cutoff()));
create policy delete_expired_only on app.activities as restrictive for delete to enduva_worker
  using (deleted_at < (select app.sync_retention_cutoff()));

create trigger sync_stamp before insert or update on app.activities
  for each row execute function app.sync_stamp();

-- The API writes every client-supplied column through the sync push and the REST edit; the database sets id-derived
-- and feed columns (version, change_seq, timestamps). A delete sets deleted_at; only the worker's purge removes rows.
grant select,
  insert (id, user_id, sport, sub_type, started_at, time_zone, duration_s, moving_time_s, distance_m, elevation_gain_m,
          avg_heart_rate, max_heart_rate, avg_speed_mps, max_speed_mps, avg_cadence, energy_kcal, rpe, title,
          description, private_notes, source, external_id, device, laps),
  update (sport, sub_type, started_at, time_zone, duration_s, moving_time_s, distance_m, elevation_gain_m,
          avg_heart_rate, max_heart_rate, avg_speed_mps, max_speed_mps, avg_cadence, energy_kcal, rpe, title,
          description, private_notes, source, external_id, device, laps, deleted_at)
  on app.activities to enduva_api;
grant select, delete on app.activities to enduva_worker;

-- app.activity_streams: derived stream data, replaced on every upload ------------------------------------------------

alter table app.activity_streams enable row level security;
alter table app.activity_streams force row level security;
create policy own_rows on app.activity_streams for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

create trigger set_updated_at before update on app.activity_streams
  for each row execute function app.set_updated_at();

-- The row goes with its activity (the purge's cascade) or the account; nobody deletes it directly.
grant select,
  insert (activity_id, user_id, sample_count, duration_s, channels, preview, route_polyline, splits),
  update (sample_count, duration_s, channels, preview, route_polyline, splits)
  on app.activity_streams to enduva_api;
grant select on app.activity_streams to enduva_worker;

-- Stream revisions (task 1.1, ADR-0003 → Revisions): the API writes every upload under a new revision and points the
-- row at it, so it inserts and updates the column.

grant insert (revision), update (revision) on app.activity_streams to enduva_api;

-- Stream best efforts (task 1.11): the API and file-import worker persist full-stream best efforts on every stream
-- upload/replacement.

grant insert (best_efforts), update (best_efforts) on app.activity_streams to enduva_api, enduva_worker;

-- File imports (task 1.4a, ADR-0003 → File import): ownership, RLS and grants of app.activity_imports,
-- the `activity-import` job queue and the function that submits an import.
--
-- Flow: `POST /v1/activity-imports` (API) inserts an `awaiting_upload` row and hands out a signed upload URL for
-- `activity-files/<user_id>/<id>`. After the upload, `POST /v1/activity-imports/{id}/submit` calls
-- app.submit_activity_import(), which turns the row `queued` and inserts its job in one statement, so an import gets
-- exactly one job, only from `awaiting_upload`, and never without committing. The worker records the outcome.

-- Ownership and RLS -----------------------------------------------------------------------------------------------

alter table app.activity_imports enable row level security;
alter table app.activity_imports force row level security;
create policy own_rows on app.activity_imports for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

create trigger set_updated_at before update on app.activity_imports
  for each row execute function app.set_updated_at();

-- Grants ----------------------------------------------------------------------------------------------------------
--
-- The API creates an import (and submits it through app.submit_activity_import()); the worker records the outcome.
-- Rows go with the account (profile cascade).

grant select, insert (user_id, time_zone) on app.activity_imports to enduva_api;
grant select, update (status, format, error, activity_id, duplicate) on app.activity_imports to enduva_worker;

-- Job queue -------------------------------------------------------------------------------------------------------
--
-- Two retries 30 s apart (doubling) for transient failures (Storage, database); a file's own error isn't retried, the
-- job completes with the import marked `failed`. A job may run 5 minutes: a parse takes at most 30 s.

select pgboss.create_queue('activity-import',
  '{"policy": "standard", "retryLimit": 2, "retryDelay": 30, "retryBackoff": true, "expireInSeconds": 300}');

-- Submitting ------------------------------------------------------------------------------------------------------
--
-- The API role has no access to the `pgboss` schema. This function consumes the caller's `awaiting_upload` import
-- (→ `queued`) and inserts its job in the same statement, the way pg-boss 12.40.0's own send() does (plans.js
-- insertJobs: the queue's retry, expiry and retention settings, `start_after` now), with `{userId, importId}` as data
-- (`userId` is what the account deletion uses to clear a deleted user's jobs) and the import id as singleton key. The
-- transition is the guard: a second call, a concurrent one (it waits for the row lock, then finds the row `queued`),
-- another user's import or any other status queues nothing and returns false. A pg-boss upgrade that changes the job
-- table re-checks this function in the same PR.
--
-- Owned by enduva_definer, which may insert into pgboss.job and read pgboss.queue (the job queue's baseline); SECURITY
-- DEFINER with the safe search path and schema-qualified operators. enduva_definer bypasses RLS, so the function
-- filters on app.current_user_id() itself.

grant select, update (status) on app.activity_imports to enduva_definer;

set role enduva_definer;

create function app.submit_activity_import(import_id pg_catalog.uuid) returns pg_catalog.bool
  language sql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
    with queued as (
      update app.activity_imports i set status = 'queued'
      where i.id operator(pg_catalog.=) import_id
        and i.user_id operator(pg_catalog.=) app.current_user_id()
        and i.status operator(pg_catalog.=) 'awaiting_upload'
      returning i.id, i.user_id
    ),
    inserted as (
      insert into pgboss.job (name, data, priority, singleton_key, start_after, created_on, expire_seconds,
                              deletion_seconds, keep_until, retry_limit, retry_delay, retry_backoff, retry_delay_max,
                              policy, dead_letter, heartbeat_seconds)
      select q.name,
             pg_catalog.jsonb_build_object('userId', i.user_id::pg_catalog.text, 'importId', i.id::pg_catalog.text),
             0, i.id::pg_catalog.text, pgboss.job_now(), pgboss.job_now(), q.expire_seconds, q.deletion_seconds,
             pgboss.job_now() operator(pg_catalog.+) pg_catalog.make_interval(secs => q.retention_seconds),
             q.retry_limit, q.retry_delay, q.retry_backoff, q.retry_delay_max, q.policy, q.dead_letter,
             q.heartbeat_seconds
      from queued i
      cross join pgboss.queue q
      where q.name operator(pg_catalog.=) 'activity-import'
      returning 1
    )
    select exists (select from inserted)
  $$;

revoke all on function app.submit_activity_import(pg_catalog.uuid) from public;
grant execute on function app.submit_activity_import(pg_catalog.uuid) to enduva_api;

set role enduva_owner;

-- File imports (task 1.4a, ADR-0003 → File import): withdrawing the health-data consent cancels the user's imports
-- that haven't been parsed (`failed` with `consent_required`), in the withdrawal's own transaction.

grant update (status, error) on app.activity_imports to enduva_api;

-- File import worker (task 1.4a, ADR-0003 → File import): the `activity-import` job creates activities through the
-- sync push and stores their streams like `PUT /v1/activities/{id}/streams`, and the retention cleanup deletes old
-- imports.

-- The push and stream code run unchanged in a worker transaction for the file's user, so the worker gets the API's
-- inserts on these tables: the client-supplied activity columns, the delivery log and the stream row. The worker only
-- creates activities; the push locks the row `for update`, which needs an update grant on some column, so it gets the
-- one it could already reach by purging: `deleted_at`. The stamp trigger and app.sync_begin() still own versions and
-- the feed sequence.
grant
  insert (id, user_id, sport, sub_type, started_at, time_zone, duration_s, moving_time_s, distance_m, elevation_gain_m,
          avg_heart_rate, max_heart_rate, avg_speed_mps, max_speed_mps, avg_cadence, energy_kcal, rpe, title,
          description, private_notes, source, external_id, device, laps),
  update (deleted_at)
  on app.activities to enduva_worker;
grant insert (user_id, mutation_id, entity, entity_id, op, base_version, status, result_version, reason)
  on app.sync_mutations to enduva_worker;
grant insert (activity_id, user_id, sample_count, duration_s, channels, preview, route_polyline, splits, revision),
  update (sample_count, duration_s, channels, preview, route_polyline, splits, revision)
  on app.activity_streams to enduva_worker;

-- Retention and reconciliation (hourly): imports without an activity of their own go after 30 days, the imports that
-- created an activity go when its tombstone is purged, imports still awaiting their file 2 h 30 min after they were
-- created fail (the 2 h upload URL lifetime, then the API's 15 min submit margin, then 15 min more, so the cleanup never
-- races a submit), and queued or parsing ones whose job is gone fail. The worker updates and deletes them per user
-- (own_rows); acting for no user, it finds the users with imports due.
grant delete on app.activity_imports to enduva_worker;
create policy worker_retention_scan on app.activity_imports for select to enduva_worker
  using (
    (select app.current_user_id()) is null
    and (
      ((activity_id is null or duplicate) and created_at < now() - interval '30 days')
      or (status = 'awaiting_upload' and created_at < now() - interval '150 minutes')
      or (status in ('queued', 'parsing') and updated_at < now() - interval '10 minutes')
    )
  );

-- Training load (task 1.12b, ADR-0006): ownership, RLS and grants of app.user_thresholds and app.activity_load.
--

-- The local day of an instant in a time zone, for the load's thresholds and day. Clients store the zone unchecked:
-- a fixed offset such as Apple's `GMT+0530` counts east of UTC (PostgreSQL would read it as POSIX, west), and a zone
-- PostgreSQL doesn't know falls back to the UTC day instead of failing the activity write.
create function app.local_date(at pg_catalog.timestamptz, zone pg_catalog.text) returns pg_catalog.date
  language plpgsql
  stable
  set search_path = pg_catalog, pg_temp
  as $$
declare
  fixed pg_catalog.text[] := pg_catalog.regexp_match(zone, '^(?:GMT|UTC)([+-])(\d{1,2}):?(\d{2})?$');
begin
  if fixed is not null then
    return ((at at time zone 'UTC') operator(pg_catalog.+) pg_catalog.make_interval(
      mins => (fixed[2]::pg_catalog.int4 operator(pg_catalog.*) 60
               operator(pg_catalog.+) coalesce(fixed[3], '0')::pg_catalog.int4)
              operator(pg_catalog.*) (case fixed[1] when '-' then -1 else 1 end)))::pg_catalog.date;
  end if;
  return (at at time zone zone)::pg_catalog.date;
exception when invalid_parameter_value then
  return (at at time zone 'UTC')::pg_catalog.date;
end
$$;

revoke all on function app.local_date(pg_catalog.timestamptz, pg_catalog.text) from public;
grant execute on function app.local_date(pg_catalog.timestamptz, pg_catalog.text) to enduva_api, enduva_worker;

-- app.user_thresholds: the user's overrides (`user`, written by the API) and the estimates (`auto`, the worker) -----

alter table app.user_thresholds enable row level security;
alter table app.user_thresholds force row level security;
create policy own_rows on app.user_thresholds for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
-- Each role writes only its own source, so an estimate never replaces or removes a value the user set. Both read
-- both sources: the load of a day takes each value from the user's rows first, then the estimates.
create policy api_writes_user on app.user_thresholds as restrictive for insert to enduva_api
  with check (source = 'user');
create policy api_updates_user on app.user_thresholds as restrictive for update to enduva_api
  using (source = 'user') with check (source = 'user');
create policy api_deletes_user on app.user_thresholds as restrictive for delete to enduva_api
  using (source = 'user');
create policy worker_writes_auto on app.user_thresholds as restrictive for insert to enduva_worker
  with check (source = 'auto');
create policy worker_updates_auto on app.user_thresholds as restrictive for update to enduva_worker
  using (source = 'auto') with check (source = 'auto');

create trigger set_updated_at before update on app.user_thresholds
  for each row execute function app.set_updated_at();

-- The user removes an override with a delete; rows otherwise go with the account (profile cascade).
grant select,
  insert (user_id, source, valid_from, hr_max, hr_rest, lthr, threshold_speed_mps, css_mps),
  update (hr_max, hr_rest, lthr, threshold_speed_mps, css_mps),
  delete
  on app.user_thresholds to enduva_api;
grant select,
  insert (user_id, source, valid_from, hr_max, hr_rest, lthr, threshold_speed_mps, css_mps),
  update (hr_max, hr_rest, lthr, threshold_speed_mps, css_mps)
  on app.user_thresholds to enduva_worker;

-- app.activity_load: derived, written wherever an activity or its stream is written (API, import worker) -----------

alter table app.activity_load enable row level security;
alter table app.activity_load force row level security;
create policy own_rows on app.activity_load for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

-- The row goes with its activity (the purge's cascade) or the account; nobody deletes it directly.
grant select,
  insert (activity_id, user_id, load_value, method, intensity_factor, is_estimate, activity_version, stream_revision,
          thresholds_version, computed_at),
  update (load_value, method, intensity_factor, is_estimate, activity_version, stream_revision, thresholds_version,
          computed_at)
  on app.activity_load to enduva_api, enduva_worker;

-- Daily training load (task 1.12b, ADR-0006): ownership, RLS and grants of app.daily_training_load and
-- app.training_load_recompute. `app.activity_load.local_date` is the day the series
-- counts a load on.

grant insert (local_date), update (local_date) on app.activity_load to enduva_api, enduva_worker;

-- app.training_load_recompute: requested wherever a load changes (API, import worker), drained by the worker --------

alter table app.training_load_recompute enable row level security;
alter table app.training_load_recompute force row level security;
create policy own_rows on app.training_load_recompute for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
-- Acting for no user, the worker finds the users with a pending recompute, then works each in their own transaction.
create policy worker_recompute_scan on app.training_load_recompute for select to enduva_worker
  using ((select app.current_user_id()) is null);

grant select, insert (user_id, from_date, requested_at), update (from_date, requested_at)
  on app.training_load_recompute to enduva_api, enduva_worker;
grant delete on app.training_load_recompute to enduva_worker;

-- app.daily_training_load: derived, written only by the recompute job; rows go with the account ---------------------

alter table app.daily_training_load enable row level security;
alter table app.daily_training_load force row level security;
create policy own_rows on app.daily_training_load for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

grant select on app.daily_training_load to enduva_api;
grant select, insert (user_id, date, load, ctl, atl, tsb), update (load, ctl, atl, tsb)
  on app.daily_training_load to enduva_worker;

-- Public share links and privacy zones (task 1.10a): ownership, RLS, grants, triggers and the narrow
-- SECURITY DEFINER lookup function for unauthenticated public share reads.

-- app.privacy_zones: user-owned sensitive locations redacted from shared routes ------------------------------------

alter table app.privacy_zones enable row level security;
alter table app.privacy_zones force row level security;
create policy own_rows on app.privacy_zones for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

create trigger set_updated_at before update on app.privacy_zones
  for each row execute function app.set_updated_at();

grant select,
  insert (user_id, label, center_lat, center_lng, radius_m),
  update (label, center_lat, center_lng, radius_m),
  delete
  on app.privacy_zones to enduva_api;
grant select on app.privacy_zones to enduva_worker;

-- app.activity_shares: explicit per-activity public share links ----------------------------------------------------

alter table app.activity_shares enable row level security;
alter table app.activity_shares force row level security;
create policy own_rows on app.activity_shares for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

create trigger set_updated_at before update on app.activity_shares
  for each row execute function app.set_updated_at();

-- Token is immutable once created: revoking deletes the row and re-sharing inserts a new token.
grant select,
  insert (activity_id, user_id, token, include_route, include_heart_rate),
  update (include_route, include_heart_rate),
  delete
  on app.activity_shares to enduva_api;
grant select on app.activity_shares to enduva_worker;

-- Public share lookup ----------------------------------------------------------------------------------------------
--
-- Owned by enduva_definer (SECURITY DEFINER), because it must read the matched share across RLS without widening any
-- table policy for enduva_api. Enforces the allowlist and privacy gates inside SQL as defense in depth: returns NULL
-- unless the share exists, the activity is live, the account is active (a profile, no row in app.account_deletions or
-- app.account_suspensions), and the owner currently holds an active `health_data` consent. The API also checks the
-- owner at Auth before it calls this (ADR-0010 → Public shares).

grant select on app.activities, app.activity_streams, app.privacy_zones, app.consents to enduva_definer;

set role enduva_definer;

create function app.public_activity_share(p_token pg_catalog.text) returns pg_catalog.jsonb
  language sql
  stable
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select pg_catalog.jsonb_build_object(
      'includeRoute', sh.include_route,
      'includeHeartRate', sh.include_heart_rate,
      'sport', a.sport,
      'startedAt', a.started_at,
      'timeZone', a.time_zone,
      'durationS', a.duration_s,
      'movingTimeS', a.moving_time_s,
      'distanceM', a.distance_m,
      'elevationGainM', a.elevation_gain_m,
      'avgSpeedMps', a.avg_speed_mps,
      'title', a.title,
      'description', a.description,
      'avgHeartRate', case when sh.include_heart_rate then a.avg_heart_rate else null end,
      'maxHeartRate', case when sh.include_heart_rate then a.max_heart_rate else null end,
      'splits', coalesce(
        (
          select pg_catalog.jsonb_agg(
            case
              when sh.include_heart_rate then pg_catalog.jsonb_build_object(
                'index', elem.value operator(pg_catalog.->) 'index',
                'startS', elem.value operator(pg_catalog.->) 'startS',
                'endS', elem.value operator(pg_catalog.->) 'endS',
                'elapsedS', elem.value operator(pg_catalog.->) 'elapsedS',
                'movingS', elem.value operator(pg_catalog.->) 'movingS',
                'distanceM', elem.value operator(pg_catalog.->) 'distanceM',
                'avgHeartRate', elem.value operator(pg_catalog.->) 'avgHeartRate',
                'maxHeartRate', elem.value operator(pg_catalog.->) 'maxHeartRate'
              )
              else pg_catalog.jsonb_build_object(
                'index', elem.value operator(pg_catalog.->) 'index',
                'startS', elem.value operator(pg_catalog.->) 'startS',
                'endS', elem.value operator(pg_catalog.->) 'endS',
                'elapsedS', elem.value operator(pg_catalog.->) 'elapsedS',
                'movingS', elem.value operator(pg_catalog.->) 'movingS',
                'distanceM', elem.value operator(pg_catalog.->) 'distanceM'
              )
            end
            order by elem.ordinality
          )
          from pg_catalog.jsonb_array_elements(coalesce(st.splits, '[]'::pg_catalog.jsonb))
            with ordinality as elem(value, ordinality)
        ),
        '[]'::pg_catalog.jsonb
      ),
      'routePolyline', case when sh.include_route then st.route_polyline else null end,
      'privacyZones', case
        when sh.include_route then coalesce(
          (
            select pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'centerLat', z.center_lat,
                'centerLng', z.center_lng,
                'radiusM', z.radius_m
              )
            )
            from app.privacy_zones z
            where z.user_id operator(pg_catalog.=) sh.user_id
          ),
          '[]'::pg_catalog.jsonb
        )
        else '[]'::pg_catalog.jsonb
      end
    )
    from app.activity_shares sh
    join app.activities a
      on a.id operator(pg_catalog.=) sh.activity_id
     and a.user_id operator(pg_catalog.=) sh.user_id
    join app.profiles p
      on p.user_id operator(pg_catalog.=) sh.user_id
    left join app.activity_streams st
      on st.activity_id operator(pg_catalog.=) a.id
     and st.user_id operator(pg_catalog.=) a.user_id
    where sh.token operator(pg_catalog.=) p_token
      and a.deleted_at is null
      and not exists (
        select from app.account_deletions d where d.user_id operator(pg_catalog.=) sh.user_id
      )
      and not exists (
        select from app.account_suspensions s where s.user_id operator(pg_catalog.=) sh.user_id
      )
      and exists (
        select from app.consents c
        where c.user_id operator(pg_catalog.=) sh.user_id
          and c.purpose operator(pg_catalog.=) 'health_data'
          and c.revoked_at is null
      )
    limit 1
  $$;

revoke all on function app.public_activity_share(pg_catalog.text) from public;
grant execute on function app.public_activity_share(pg_catalog.text) to enduva_api;

set role enduva_owner;

-- VO2max (task 1.13): ownership, RLS, grants and triggers of app.vo2max_readings (a synced entity, ADR-0004) and
-- app.vo2max_estimates.

-- app.vo2max_readings: the synced-table checklist (packages/db/README.md → Synced tables) ---------------------------

alter table app.vo2max_readings enable row level security;
alter table app.vo2max_readings force row level security;
create policy own_rows on app.vo2max_readings for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy worker_purge_scan on app.vo2max_readings for select to enduva_worker
  using ((select app.current_user_id()) is null and deleted_at < (select app.sync_retention_cutoff()));
create policy delete_expired_only on app.vo2max_readings as restrictive for delete to enduva_worker
  using (deleted_at < (select app.sync_retention_cutoff()));

create trigger sync_stamp before insert or update on app.vo2max_readings
  for each row execute function app.sync_stamp();

-- The API writes every client-supplied column through the sync push; the database sets the feed columns. A delete
-- sets deleted_at; only the worker's purge removes rows.
grant select,
  insert (id, user_id, measured_at, time_zone, value, source, external_id),
  update (measured_at, time_zone, value, source, external_id, deleted_at)
  on app.vo2max_readings to enduva_api;
grant select, delete on app.vo2max_readings to enduva_worker;

-- app.vo2max_estimates: derived, written wherever an activity's load is (API, import and recompute worker) -----------

alter table app.vo2max_estimates enable row level security;
alter table app.vo2max_estimates force row level security;
create policy own_rows on app.vo2max_estimates for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

-- A refresh deletes the row when no estimate applies any more; otherwise it goes with its activity or the account.
grant select,
  insert (activity_id, user_id, value, method, activity_version, computed_at),
  update (value, method, activity_version, computed_at),
  delete
  on app.vo2max_estimates to enduva_api, enduva_worker;

-- AI usage and activity analyses (tasks 1.8, 1.9): ownership, RLS, grants and the worker's queue scan.

-- app.ai_usage: one row per provider call, written by the AI runner in the egress transaction (API or worker) -------

alter table app.ai_usage enable row level security;
alter table app.ai_usage force row level security;
create policy own_rows on app.ai_usage for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

-- Append-only: a record goes with the account.
grant select, insert (user_id, feature, prompt, model_id, input_tokens, output_tokens) on app.ai_usage
  to enduva_api, enduva_worker;

-- app.activity_analyses: requested by the API (ingest, regenerate) and the import worker, worked by the worker -----

alter table app.activity_analyses enable row level security;
alter table app.activity_analyses force row level security;
create policy own_rows on app.activity_analyses for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
-- Acting for no user, the worker sees the pending rows only: its queue.
create policy worker_pending_scan on app.activity_analyses for select to enduva_worker
  using ((select app.current_user_id()) is null and status = 'pending');

-- A request (re)sets the row to `pending`; the worker completes it or removes it (dropped job). A deleted activity
-- removes its analysis.
grant select,
  insert (activity_id, user_id, status, requested_at),
  update (status, text, prompt, model_id, locale, requested_at, completed_at),
  delete
  on app.activity_analyses to enduva_api, enduva_worker;

-- Strength workout analyses (#520): ownership, RLS, grants and the worker's queue scan, like app.activity_analyses.
--

alter table app.workout_analyses enable row level security;
alter table app.workout_analyses force row level security;
create policy own_rows on app.workout_analyses for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
-- Acting for no user, the worker sees the pending rows only: its queue.
create policy worker_pending_scan on app.workout_analyses for select to enduva_worker
  using ((select app.current_user_id()) is null and status = 'pending');

-- A request (re)sets the row to `pending`; the worker completes it or removes it (dropped job). A deleted workout
-- removes its analysis.
grant select,
  insert (workout_id, user_id, status, requested_at),
  update (status, text, prompt, model_id, locale, requested_at, completed_at),
  delete
  on app.workout_analyses to enduva_api, enduva_worker;

-- The overall AI analysis (#520): ownership, RLS and grants of app.overall_analyses and the worker's queue scan.
--
--
-- Flow: `POST /v1/ai/overall-analyses` (API) inserts a `pending` row (at most one per user, a partial unique index)
-- and removes the user's `failed` ones. The worker builds the context and makes the call through the egress gate,
-- then writes the output (`ready`), marks the row `failed`, or removes it when the gate refuses (dropped job). Ready
-- rows are the versions: kept until the account is deleted (profile cascade), like the activity analyses.

alter table app.overall_analyses enable row level security;
alter table app.overall_analyses force row level security;
create policy own_rows on app.overall_analyses for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
-- Acting for no user, the worker sees the pending rows only: its queue.
create policy worker_pending_scan on app.overall_analyses for select to enduva_worker
  using ((select app.current_user_id()) is null and status = 'pending');

grant select, insert (user_id, status), delete on app.overall_analyses to enduva_api;
grant select, update (status, input_summary, output, locale, prompt, model_id, completed_at), delete
  on app.overall_analyses to enduva_worker;
