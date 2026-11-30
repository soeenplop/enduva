-- Activities (task 1.1): ownership, RLS, grants and triggers of app.activities (a synced entity, ADR-0004) and
-- app.activity_streams, the entity's registration and the private `activity-streams` bucket (ADR-0003). Hand-written.

-- app.activities: the synced-table checklist (packages/db/README.md → Synced tables) ---------------------------------

alter table app.activities owner to enduva_owner;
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

insert into app.sync_entities (name) values ('activity');

-- app.activity_streams: derived stream data, replaced on every upload ------------------------------------------------

alter table app.activity_streams owner to enduva_owner;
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

-- Storage ---------------------------------------------------------------------------------------------------------
--
-- Full streams, `<user_id>/<activity_id>.json.gz`. Private with no Storage policy, like every bucket: only the
-- server's secret key reaches it, and the export and account deletion find the objects under `<user_id>/`.

insert into storage.buckets (id, name, public) values ('activity-streams', 'activity-streams', false)
  on conflict (id) do nothing;
