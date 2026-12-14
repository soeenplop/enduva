-- Existing row policies, health purge and export cover the optional daily resting total.
grant insert (resting_kcal), update (resting_kcal) on app.daily_active_energy to enduva_api;
