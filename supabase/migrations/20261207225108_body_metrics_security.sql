-- Body metrics (task 3.3b): ownership, RLS, grants and triggers of app.body_metrics (a synced entity, ADR-0004) and
-- the entity's registration, following the synced-table checklist (packages/db/README.md → Synced tables).
-- Hand-written.

alter table app.body_metrics owner to enduva_owner;
alter table app.body_metrics enable row level security;
alter table app.body_metrics force row level security;
create policy own_rows on app.body_metrics for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
create policy worker_purge_scan on app.body_metrics for select to enduva_worker
  using ((select app.current_user_id()) is null and deleted_at < (select app.sync_retention_cutoff()));
create policy delete_expired_only on app.body_metrics as restrictive for delete to enduva_worker
  using (deleted_at < (select app.sync_retention_cutoff()));

create trigger sync_stamp before insert or update on app.body_metrics
  for each row execute function app.sync_stamp();

-- The API writes every client-supplied column through the sync push or the REST endpoints; the database sets the feed
-- columns. A delete sets deleted_at; only the worker's purge removes rows.
grant select,
  insert (id, user_id, kind, value, measured_at, time_zone, source, external_id),
  update (kind, value, measured_at, time_zone, source, external_id, deleted_at)
  on app.body_metrics to enduva_api;
grant select, delete on app.body_metrics to enduva_worker;

insert into app.sync_entities (name) values ('body_metric');
