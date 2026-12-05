CREATE TABLE "app"."vo2max_estimates" (
	"activity_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"value" double precision NOT NULL,
	"method" text NOT NULL,
	"activity_version" bigint NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vo2max_estimates_method_check" CHECK ("app"."vo2max_estimates"."method" in ('acsm_hrr')),
	CONSTRAINT "vo2max_estimates_value_check" CHECK ("app"."vo2max_estimates"."value" between 10 and 100)
);
--> statement-breakpoint
CREATE TABLE "app"."vo2max_readings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"measured_at" timestamp with time zone NOT NULL,
	"time_zone" text NOT NULL,
	"value" double precision NOT NULL,
	"source" text NOT NULL,
	"external_id" text NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"change_seq" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vo2max_readings_source_check" CHECK ("app"."vo2max_readings"."source" in ('apple_health')),
	CONSTRAINT "vo2max_readings_value_check" CHECK ("app"."vo2max_readings"."value" between 10 and 100),
	CONSTRAINT "vo2max_readings_time_zone_check" CHECK (length("app"."vo2max_readings"."time_zone") between 1 and 64),
	CONSTRAINT "vo2max_readings_external_id_check" CHECK (length("app"."vo2max_readings"."external_id") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "app"."vo2max_estimates" ADD CONSTRAINT "vo2max_estimates_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."vo2max_estimates" ADD CONSTRAINT "vo2max_estimates_activity_id_user_id_activities_id_user_id_fk" FOREIGN KEY ("activity_id","user_id") REFERENCES "app"."activities"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."vo2max_readings" ADD CONSTRAINT "vo2max_readings_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "vo2max_readings_feed_idx" ON "app"."vo2max_readings" USING btree ("user_id","change_seq","id");--> statement-breakpoint
CREATE INDEX "vo2max_readings_purge_idx" ON "app"."vo2max_readings" USING btree ("deleted_at") WHERE "app"."vo2max_readings"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "vo2max_readings_trend_idx" ON "app"."vo2max_readings" USING btree ("user_id","measured_at");--> statement-breakpoint
CREATE UNIQUE INDEX "vo2max_readings_external_id_key" ON "app"."vo2max_readings" USING btree ("user_id","source","external_id");