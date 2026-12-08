-- Body metrics follow-ups (#471). Hand-written.
--
-- A HealthKit tombstone is never purged: it holds the sample's dedup key, so a later import can't bring a deleted
-- sample back. The tombstone is a small row, and the purge only removes manual ones. Its scan of expired rows doesn't
-- list HealthKit tombstones, and the restrictive delete policy keeps them even if the purge selects them.
alter policy worker_purge_scan on app.body_metrics
  using ((select app.current_user_id()) is null and deleted_at < (select app.sync_retention_cutoff())
         and source = 'manual');
alter policy delete_expired_only on app.body_metrics
  using (deleted_at < (select app.sync_retention_cutoff()) and source = 'manual');

-- A value's provenance is fixed at create: an update can't change its source or HealthKit sample id. A violation is a
-- check violation, so the sync push rejects it (`constraint_violation`) and REST answers 400. The sample id compares
-- case-insensitively: the API stores new ids in lower case, older ones may be upper case (an update lower-cases them).
create function app.body_metrics_keep_provenance() returns trigger
  language plpgsql
  set search_path = pg_catalog, pg_temp
as $$
begin
  if new.source is distinct from old.source or lower(new.external_id) is distinct from lower(old.external_id) then
    raise exception 'A body metric''s source and external_id can''t change'
      using errcode = 'check_violation', table = 'body_metrics', constraint = 'body_metrics_provenance_check';
  end if;
  return new;
end;
$$;
alter function app.body_metrics_keep_provenance() owner to enduva_owner;
revoke all on function app.body_metrics_keep_provenance() from public;

create trigger keep_provenance before update of source, external_id on app.body_metrics
  for each row execute function app.body_metrics_keep_provenance();
