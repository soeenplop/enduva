CREATE TABLE "app"."workout_load" (
	"workout_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"load_value" double precision,
	"method" text,
	"intensity_factor" double precision,
	"workout_version" bigint NOT NULL,
	"local_date" date,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workout_load_method_check" CHECK ("app"."workout_load"."method" in ('hrtss', 'rtss', 'stss', 'srpe_if')),
	CONSTRAINT "workout_load_value_check" CHECK (("app"."workout_load"."load_value" is null) = ("app"."workout_load"."method" is null) and ("app"."workout_load"."load_value" is null) = ("app"."workout_load"."intensity_factor" is null)
          and "app"."workout_load"."load_value" >= 0 and "app"."workout_load"."intensity_factor" >= 0)
);
--> statement-breakpoint
ALTER TABLE "app"."workout_load" ADD CONSTRAINT "workout_load_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."workout_load" ADD CONSTRAINT "workout_load_workout_id_user_id_workouts_id_user_id_fk" FOREIGN KEY ("workout_id","user_id") REFERENCES "app"."workouts"("id","user_id") ON DELETE cascade ON UPDATE no action;