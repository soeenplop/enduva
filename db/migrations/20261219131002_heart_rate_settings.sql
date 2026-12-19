ALTER TABLE "app"."activity_load" ADD COLUMN "peak_hr_5s" double precision;--> statement-breakpoint
ALTER TABLE "app"."profiles" ADD COLUMN "hr_max_formula" text DEFAULT 'nes' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."profiles" ADD CONSTRAINT "profiles_hr_max_formula_check" CHECK ("app"."profiles"."hr_max_formula" in ('nes', 'tanaka', 'robergs', 'haskell', 'londeree', 'miller', 'wohlfart', 'observed'));--> statement-breakpoint
grant update (hr_max_formula) on app.profiles to enduva_api;--> statement-breakpoint
grant insert (peak_hr_5s), update (peak_hr_5s) on app.activity_load to enduva_api, enduva_worker;--> statement-breakpoint

-- Apple Health imports may update daily resting HR and zone boundaries, never manual or worker estimates.
alter policy api_writes_user on app.user_thresholds with check (source = 'user' or (source = 'apple_health'
    and (hr_zone_boundaries is not null or hr_rest is not null)
    and hr_max is null and lthr is null and threshold_speed_mps is null and css_mps is null));--> statement-breakpoint
alter policy api_updates_user on app.user_thresholds
  using (source in ('user', 'apple_health')) with check (source = 'user' or (source = 'apple_health'
    and (hr_zone_boundaries is not null or hr_rest is not null)
    and hr_max is null and lthr is null and threshold_speed_mps is null and css_mps is null));--> statement-breakpoint

-- Backfill measured peaks and recompute dated thresholds under the new default.
grant insert on app.training_load_rebuild to enduva_definer;--> statement-breakpoint
set role enduva_definer;--> statement-breakpoint
insert into app.training_load_rebuild (user_id) select user_id from app.profiles on conflict do nothing;--> statement-breakpoint
set role enduva_owner;--> statement-breakpoint
revoke insert on app.training_load_rebuild from enduva_definer;--> statement-breakpoint
alter policy compatible_load_worker on app.training_load_rebuild
  using (nullif(current_setting('enduva.load_rules_version', true), '')::integer >= 5);
