-- Runs as enduva_owner (db/README.md → Writing a migration).
-- Reuse the consent-aware rebuild queue (#710). The worker checks the rules version on each activity.
grant insert on app.training_load_rebuild to enduva_definer;
set role enduva_definer;
insert into app.training_load_rebuild (user_id) select user_id from app.profiles on conflict do nothing;
set role enduva_owner;
revoke insert on app.training_load_rebuild from enduva_definer;

-- During a rolling deploy the previous worker also knows this queue. Only a worker advertising support
-- for the new scoring rules may see its markers. The API still reports pending under its own policy.
create policy compatible_load_worker on app.training_load_rebuild as restrictive for select to enduva_worker
  using (nullif(current_setting('enduva.load_rules_version', true), '')::integer >= 4);
