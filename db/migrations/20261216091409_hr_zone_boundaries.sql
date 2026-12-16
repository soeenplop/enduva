ALTER TABLE "app"."user_thresholds" ADD COLUMN "hr_zone_boundaries" double precision[];--> statement-breakpoint
ALTER TABLE "app"."user_thresholds" ADD CONSTRAINT "user_thresholds_hr_zones_check" CHECK (array_ndims("app"."user_thresholds"."hr_zone_boundaries") = 1 and cardinality("app"."user_thresholds"."hr_zone_boundaries") = 4
          and array_position("app"."user_thresholds"."hr_zone_boundaries", null) is null
          and "app"."user_thresholds"."hr_zone_boundaries"[1] >= 30 and "app"."user_thresholds"."hr_zone_boundaries"[4] <= 250
          and "app"."user_thresholds"."hr_zone_boundaries"[1] < "app"."user_thresholds"."hr_zone_boundaries"[2]
          and "app"."user_thresholds"."hr_zone_boundaries"[2] < "app"."user_thresholds"."hr_zone_boundaries"[3]
          and "app"."user_thresholds"."hr_zone_boundaries"[3] < "app"."user_thresholds"."hr_zone_boundaries"[4]);--> statement-breakpoint

-- User-set heart-rate zone boundaries (#699) on `source = 'user'` threshold overrides, and read access on
-- `app.training_load_rebuild` so `GET /v1/training-load` reports `pending: true` while a post-deploy rebuild is queued.

grant insert (hr_zone_boundaries), update (hr_zone_boundaries) on app.user_thresholds to enduva_api;

create policy api_reads_own on app.training_load_rebuild for select to enduva_api
  using (user_id = (select app.current_user_id()));
grant select on app.training_load_rebuild to enduva_api;
