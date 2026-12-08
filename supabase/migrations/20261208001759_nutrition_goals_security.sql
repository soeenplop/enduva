-- Nutrition goals (task 3.5): ownership, RLS, grants and triggers of app.nutrition_goals, one row per user. The API
-- writes the user's own row (REST only, not synced); the worker reads it for the data export. Hand-written.

alter table app.nutrition_goals owner to enduva_owner;
alter table app.nutrition_goals enable row level security;
alter table app.nutrition_goals force row level security;
create policy own_rows on app.nutrition_goals for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

create trigger set_updated_at before update on app.nutrition_goals
  for each row execute function app.set_updated_at();

grant select,
  insert (user_id, goal, pace_kg_per_week, activity_level, dynamic_mode, training_energy_factor, protein_g_per_kg,
    fat_share),
  update (goal, pace_kg_per_week, activity_level, dynamic_mode, training_energy_factor, protein_g_per_kg, fat_share),
  delete
  on app.nutrition_goals to enduva_api;
grant select on app.nutrition_goals to enduva_worker;
