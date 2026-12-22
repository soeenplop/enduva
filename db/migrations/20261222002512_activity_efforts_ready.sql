-- The runner refreshes existing streams in separate transactions before recording this version.
-- The old reader remains in service until the migration job succeeds.
revoke select, insert, delete on app.activity_best_efforts from enduva_definer;
revoke execute on function app.refresh_activity_efforts(uuid), app.effort_key(timestamptz) from enduva_definer;
