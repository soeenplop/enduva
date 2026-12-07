CREATE TABLE "app"."hevy_exercises" (
	"user_id" uuid NOT NULL,
	"template_id" text NOT NULL,
	"exercise_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hevy_exercises_user_id_template_id_pk" PRIMARY KEY("user_id","template_id"),
	CONSTRAINT "hevy_exercises_template_id_check" CHECK (length("app"."hevy_exercises"."template_id") between 1 and 100)
);
--> statement-breakpoint
CREATE TABLE "app"."hevy_workouts" (
	"user_id" uuid NOT NULL,
	"hevy_workout_id" text NOT NULL,
	"workout_id" uuid NOT NULL,
	"hevy_updated_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hevy_workouts_user_id_hevy_workout_id_pk" PRIMARY KEY("user_id","hevy_workout_id"),
	CONSTRAINT "hevy_workouts_hevy_workout_id_check" CHECK (length("app"."hevy_workouts"."hevy_workout_id") between 1 and 100)
);
--> statement-breakpoint
ALTER TABLE "app"."workouts" DROP CONSTRAINT "workouts_source_check";--> statement-breakpoint
ALTER TABLE "app"."hevy_exercises" ADD CONSTRAINT "hevy_exercises_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."hevy_workouts" ADD CONSTRAINT "hevy_workouts_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."workouts" ADD CONSTRAINT "workouts_source_check" CHECK ("app"."workouts"."source" in ('ios', 'watch', 'web', 'hevy'));