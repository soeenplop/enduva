CREATE TABLE "app"."activity_load" (
	"activity_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"load_value" double precision,
	"method" text,
	"intensity_factor" double precision,
	"is_estimate" boolean DEFAULT false NOT NULL,
	"activity_version" bigint NOT NULL,
	"stream_revision" uuid,
	"thresholds_version" text NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "activity_load_method_check" CHECK ("app"."activity_load"."method" in ('hrtss', 'rtss', 'stss', 'srpe_if')),
	CONSTRAINT "activity_load_value_check" CHECK (("app"."activity_load"."load_value" is null) = ("app"."activity_load"."method" is null) and ("app"."activity_load"."load_value" is null) = ("app"."activity_load"."intensity_factor" is null)
          and "app"."activity_load"."load_value" >= 0 and "app"."activity_load"."intensity_factor" >= 0),
	CONSTRAINT "activity_load_thresholds_version_check" CHECK (length("app"."activity_load"."thresholds_version") <= 1000)
);
--> statement-breakpoint
CREATE TABLE "app"."user_thresholds" (
	"user_id" uuid NOT NULL,
	"source" text NOT NULL,
	"valid_from" date NOT NULL,
	"hr_max" double precision,
	"hr_rest" double precision,
	"lthr" double precision,
	"threshold_speed_mps" double precision,
	"css_mps" double precision,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_thresholds_user_id_source_valid_from_pk" PRIMARY KEY("user_id","source","valid_from"),
	CONSTRAINT "user_thresholds_source_check" CHECK ("app"."user_thresholds"."source" in ('auto', 'user')),
	CONSTRAINT "user_thresholds_heart_rate_check" CHECK ("app"."user_thresholds"."hr_max" between 60 and 250 and "app"."user_thresholds"."hr_rest" between 20 and 150 and "app"."user_thresholds"."lthr" between 60 and 250),
	CONSTRAINT "user_thresholds_speed_check" CHECK ("app"."user_thresholds"."threshold_speed_mps" between 0.5 and 10 and "app"."user_thresholds"."css_mps" between 0.2 and 3)
);
--> statement-breakpoint
ALTER TABLE "app"."activity_load" ADD CONSTRAINT "activity_load_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."activity_load" ADD CONSTRAINT "activity_load_activity_id_user_id_activities_id_user_id_fk" FOREIGN KEY ("activity_id","user_id") REFERENCES "app"."activities"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."user_thresholds" ADD CONSTRAINT "user_thresholds_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;