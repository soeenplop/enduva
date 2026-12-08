-- Activity source of the nutrition goal and daily active energy (#496): the API writes the new goal columns, and the
-- user's own daily active kcal (REST only, not synced, only with the health_data consent); the worker reads them for
-- the data export; the account deletion removes them through the profile cascade. The old dynamic_mode and
-- training_energy_factor columns keep their grants until the contract step drops them. Hand-written.

grant insert (activity_source, active_energy_share, active_energy_window_days),
  update (activity_source, active_energy_share, active_energy_window_days)
  on app.nutrition_goals to enduva_api;

alter table app.daily_active_energy owner to enduva_owner;
alter table app.daily_active_energy enable row level security;
alter table app.daily_active_energy force row level security;
create policy own_rows on app.daily_active_energy for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

create trigger set_updated_at before update on app.daily_active_energy
  for each row execute function app.set_updated_at();

grant select, insert (user_id, day, kcal), update (kcal) on app.daily_active_energy to enduva_api;
grant select on app.daily_active_energy to enduva_worker;
