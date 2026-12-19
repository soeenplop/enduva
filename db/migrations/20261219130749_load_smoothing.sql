-- Runs as enduva_owner (db/README.md → Writing a migration).
-- Reuse the consent-aware rebuild queue (#714). The worker checks the rules version on each activity.
grant insert on app.training_load_rebuild to enduva_definer;
set role enduva_definer;
insert into app.training_load_rebuild (user_id) select user_id from app.profiles on conflict do nothing;
set role enduva_owner;
revoke insert on app.training_load_rebuild from enduva_definer;

-- Keep the existing activity version check and require a worker that knows the new series weights.
create policy compatible_series_worker on app.training_load_rebuild as restrictive for select to enduva_worker
  using (nullif(current_setting('enduva.load_series_version', true), '')::integer >= 2);
