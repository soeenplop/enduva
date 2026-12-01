-- File import worker (task 1.4a, ADR-0003 → File import): the `activity-import` job creates activities through the
-- sync push and stores their streams like `PUT /v1/activities/{id}/streams`, and the retention cleanup deletes old
-- imports. Hand-written.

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
