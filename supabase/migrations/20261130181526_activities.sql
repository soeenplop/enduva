CREATE TABLE "app"."activities" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"sport" text NOT NULL,
	"sub_type" text,
	"started_at" timestamp with time zone NOT NULL,
	"time_zone" text NOT NULL,
	"duration_s" double precision NOT NULL,
	"moving_time_s" double precision,
	"distance_m" double precision,
	"elevation_gain_m" double precision,
	"avg_heart_rate" double precision,
	"max_heart_rate" double precision,
	"avg_speed_mps" double precision,
	"max_speed_mps" double precision,
	"avg_cadence" double precision,
	"energy_kcal" double precision,
	"rpe" smallint,
	"title" text,
	"description" text,
	"private_notes" text,
	"source" text NOT NULL,
	"external_id" text,
	"device" text,
	"laps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"change_seq" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "activities_id_user_id_key" UNIQUE("id","user_id"),
	CONSTRAINT "activities_sport_check" CHECK ("app"."activities"."sport" in ('run', 'ride', 'hike', 'swim_pool', 'swim_open_water')),
	CONSTRAINT "activities_source_check" CHECK ("app"."activities"."source" in ('healthkit', 'fit', 'gpx', 'tcx', 'manual')),
	CONSTRAINT "activities_sub_type_check" CHECK ("app"."activities"."sub_type" ~ '^[a-z][a-z0-9_]{0,31}$'),
	CONSTRAINT "activities_time_zone_check" CHECK (length("app"."activities"."time_zone") between 1 and 64),
	CONSTRAINT "activities_measures_check" CHECK ("app"."activities"."duration_s" >= 0 and "app"."activities"."moving_time_s" >= 0 and "app"."activities"."distance_m" >= 0 and "app"."activities"."elevation_gain_m" >= 0
          and "app"."activities"."avg_speed_mps" >= 0 and "app"."activities"."max_speed_mps" >= 0 and "app"."activities"."avg_cadence" >= 0 and "app"."activities"."energy_kcal" >= 0),
	CONSTRAINT "activities_heart_rate_check" CHECK ("app"."activities"."avg_heart_rate" between 0 and 300 and "app"."activities"."max_heart_rate" between 0 and 300),
	CONSTRAINT "activities_rpe_check" CHECK ("app"."activities"."rpe" between 1 and 10),
	CONSTRAINT "activities_text_check" CHECK (length("app"."activities"."title") <= 200 and length("app"."activities"."description") <= 4000 and length("app"."activities"."private_notes") <= 4000
          and length("app"."activities"."external_id") between 1 and 200 and length("app"."activities"."device") <= 200),
	CONSTRAINT "activities_laps_check" CHECK (jsonb_typeof("app"."activities"."laps") = 'array' and jsonb_array_length("app"."activities"."laps") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "app"."activity_streams" (
	"activity_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"sample_count" integer NOT NULL,
	"duration_s" double precision NOT NULL,
	"channels" text[] NOT NULL,
	"preview" jsonb NOT NULL,
	"route_polyline" text,
	"splits" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "activity_streams_sample_count_check" CHECK ("app"."activity_streams"."sample_count" between 1 and 100000),
	CONSTRAINT "activity_streams_duration_check" CHECK ("app"."activity_streams"."duration_s" >= 0),
	CONSTRAINT "activity_streams_preview_check" CHECK (jsonb_typeof("app"."activity_streams"."preview") = 'object'),
	CONSTRAINT "activity_streams_splits_check" CHECK (jsonb_typeof("app"."activity_streams"."splits") = 'array')
);
--> statement-breakpoint
ALTER TABLE "app"."activities" ADD CONSTRAINT "activities_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."activity_streams" ADD CONSTRAINT "activity_streams_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."activity_streams" ADD CONSTRAINT "activity_streams_activity_id_user_id_activities_id_user_id_fk" FOREIGN KEY ("activity_id","user_id") REFERENCES "app"."activities"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activities_feed_idx" ON "app"."activities" USING btree ("user_id","change_seq","id");--> statement-breakpoint
CREATE INDEX "activities_purge_idx" ON "app"."activities" USING btree ("deleted_at") WHERE "app"."activities"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "activities_list_idx" ON "app"."activities" USING btree ("user_id","started_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "activities_external_id_key" ON "app"."activities" USING btree ("user_id","source","external_id") WHERE "app"."activities"."external_id" is not null;