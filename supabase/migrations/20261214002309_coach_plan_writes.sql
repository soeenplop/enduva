-- The coach changes training plans (#86 phase 3, ADR-0011). Undoing a delete puts the same rows back, so links to them
-- and older changes keep working: the API may insert a row's id and state. `created_at` stays the database's. A planned
-- session can change its kind, e.g. from a run to a rest day. Row-level security still limits both tables to the user's
-- own rows. Hand-written.

grant insert (id, status) on app.training_plans to enduva_api;
grant insert (id, original_date, status, completed_activity_id, completed_workout_id, completion_source),
  update (kind)
  on app.planned_sessions to enduva_api;
