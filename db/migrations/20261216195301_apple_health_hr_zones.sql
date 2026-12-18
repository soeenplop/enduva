ALTER TABLE "app"."user_thresholds" DROP CONSTRAINT "user_thresholds_source_check";--> statement-breakpoint
ALTER TABLE "app"."user_thresholds" ADD CONSTRAINT "user_thresholds_source_check" CHECK ("app"."user_thresholds"."source" in ('auto', 'user', 'apple_health'));--> statement-breakpoint

-- The API may sync zone boundaries only. Scalar estimates remain worker-owned.
alter policy api_writes_user on app.user_thresholds with check (source = 'user' or (source = 'apple_health' and hr_zone_boundaries is not null
    and hr_max is null and hr_rest is null and lthr is null and threshold_speed_mps is null and css_mps is null));--> statement-breakpoint
alter policy api_updates_user on app.user_thresholds
  using (source in ('user', 'apple_health')) with check (source = 'user' or (source = 'apple_health' and hr_zone_boundaries is not null
    and hr_max is null and hr_rest is null and lthr is null and threshold_speed_mps is null and css_mps is null));
