-- Training load (task 1.12b, ADR-0006): ownership, RLS and grants of app.user_thresholds and app.activity_load.
-- Hand-written.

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
