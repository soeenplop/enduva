-- Medication periods (#488): ownership, RLS, grants and triggers of app.medication_periods. Special-category health
-- data: the API writes the user's own rows (REST only, not synced, only with the health_data consent); the worker
-- reads them for the data export; the account deletion removes them through the profile cascade. Hand-written.

alter table app.medication_periods owner to enduva_owner;
alter table app.medication_periods enable row level security;
alter table app.medication_periods force row level security;
create policy own_rows on app.medication_periods for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

create trigger set_updated_at before update on app.medication_periods
  for each row execute function app.set_updated_at();

grant select,
  insert (user_id, substance, custom_substance, start_date, end_date, dose_amount, dose_unit, frequency, effect,
    effect_value),
  update (substance, custom_substance, start_date, end_date, dose_amount, dose_unit, frequency, effect, effect_value),
  delete
  on app.medication_periods to enduva_api;
grant select on app.medication_periods to enduva_worker;
