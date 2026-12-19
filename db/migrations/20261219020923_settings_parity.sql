ALTER TABLE "app"."user_settings" ADD COLUMN "units" text DEFAULT 'metric' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."user_settings" ADD COLUMN "water_ml" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."user_settings" ADD COLUMN "apple_status" jsonb;--> statement-breakpoint
ALTER TABLE "app"."user_settings" ADD CONSTRAINT "user_settings_units_check" CHECK ("app"."user_settings"."units" in ('metric','imperial'));--> statement-breakpoint
ALTER TABLE "app"."user_settings" ADD CONSTRAINT "user_settings_water_check" CHECK ("app"."user_settings"."water_ml" between 0 and 10000);
grant update (water_ml, units, apple_status) on app.user_settings to enduva_api;
