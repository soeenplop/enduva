-- Training load (task 1.12b, ADR-0006): ownership, RLS and grants of app.user_thresholds and app.activity_load.
-- Hand-written.

-- The local day of an instant in a time zone, for the load's thresholds and day. Clients store the zone unchecked:
-- a fixed offset such as Apple's `GMT+0530` counts east of UTC (PostgreSQL would read it as POSIX, west), and a zone
-- PostgreSQL doesn't know falls back to the UTC day instead of failing the activity write.
set role enduva_owner;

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

reset role;

-- app.user_thresholds: the user's overrides (`user`, written by the API) and the estimates (`auto`, the worker) -----

alter table app.user_thresholds owner to enduva_owner;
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

alter table app.activity_load owner to enduva_owner;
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
