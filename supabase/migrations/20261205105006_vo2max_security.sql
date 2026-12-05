-- VO2max (task 1.13): ownership, RLS, grants and triggers of app.vo2max_readings (a synced entity, ADR-0004) and
-- app.vo2max_estimates, and the entity's registration. Hand-written.

-- app.vo2max_readings: the synced-table checklist (packages/db/README.md → Synced tables) ---------------------------

alter table app.vo2max_readings owner to enduva_owner;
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

insert into app.sync_entities (name) values ('vo2max_reading');

-- app.vo2max_estimates: derived, written wherever an activity's load is (API, import and recompute worker) -----------

alter table app.vo2max_estimates owner to enduva_owner;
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
