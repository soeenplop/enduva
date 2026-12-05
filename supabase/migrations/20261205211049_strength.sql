CREATE TABLE "app"."routine_folders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"change_seq" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "routine_folders_name_check" CHECK (length(btrim("app"."routine_folders"."name")) between 1 and 100 and length("app"."routine_folders"."name") <= 100)
);
--> statement-breakpoint
CREATE TABLE "app"."routines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"change_seq" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"folder_id" uuid,
	"name" text NOT NULL,
	"notes" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"exercises" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "routines_name_check" CHECK (length(btrim("app"."routines"."name")) between 1 and 100 and length("app"."routines"."name") <= 100),
	CONSTRAINT "routines_notes_check" CHECK (length("app"."routines"."notes") between 1 and 4000),
	CONSTRAINT "routines_exercises_check" CHECK (jsonb_typeof("app"."routines"."exercises") = 'array' and jsonb_array_length("app"."routines"."exercises") <= 50)
);
--> statement-breakpoint
CREATE TABLE "app"."workout_exercises" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"change_seq" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workout_id" uuid NOT NULL,
	"exercise_id" uuid NOT NULL,
	"sort_order" integer NOT NULL,
	"superset_group" smallint,
	"notes" text,
	CONSTRAINT "workout_exercises_id_user_id_key" UNIQUE("id","user_id"),
	CONSTRAINT "workout_exercises_sort_order_check" CHECK ("app"."workout_exercises"."sort_order" >= 0),
	CONSTRAINT "workout_exercises_superset_group_check" CHECK ("app"."workout_exercises"."superset_group" between 0 and 100),
	CONSTRAINT "workout_exercises_notes_check" CHECK (length("app"."workout_exercises"."notes") between 1 and 4000)
);
--> statement-breakpoint
CREATE TABLE "app"."workout_sets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"change_seq" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workout_exercise_id" uuid NOT NULL,
	"sort_order" integer NOT NULL,
	"kind" text NOT NULL,
	"weight_kg" double precision,
	"reps" integer,
	"duration_s" double precision,
	"distance_m" double precision,
	"rpe" double precision,
	"rir" smallint,
	"completed_at" timestamp with time zone,
	CONSTRAINT "workout_sets_sort_order_check" CHECK ("app"."workout_sets"."sort_order" >= 0),
	CONSTRAINT "workout_sets_kind_check" CHECK ("app"."workout_sets"."kind" in ('normal', 'warmup', 'drop', 'failure')),
	CONSTRAINT "workout_sets_weight_kg_check" CHECK ("app"."workout_sets"."weight_kg" between 0 and 1000),
	CONSTRAINT "workout_sets_reps_check" CHECK ("app"."workout_sets"."reps" between 0 and 10000),
	CONSTRAINT "workout_sets_duration_s_check" CHECK ("app"."workout_sets"."duration_s" between 0 and 1e6),
	CONSTRAINT "workout_sets_distance_m_check" CHECK ("app"."workout_sets"."distance_m" between 0 and 1e6),
	CONSTRAINT "workout_sets_rpe_check" CHECK ("app"."workout_sets"."rpe" between 1 and 10),
	CONSTRAINT "workout_sets_rir_check" CHECK ("app"."workout_sets"."rir" between 0 and 20)
);
--> statement-breakpoint
CREATE TABLE "app"."workouts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"change_seq" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"routine_id" uuid,
	"title" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"time_zone" text NOT NULL,
	"notes" text,
	"source" text NOT NULL,
	"recording_mode" text NOT NULL,
	"healthkit_save_owner" text NOT NULL,
	"healthkit_status" text,
	"healthkit_workout_uuid" uuid,
	"avg_heart_rate" double precision,
	"max_heart_rate" double precision,
	"energy_kcal" double precision,
	"rpe" smallint,
	CONSTRAINT "workouts_id_user_id_key" UNIQUE("id","user_id"),
	CONSTRAINT "workouts_title_check" CHECK (length(btrim("app"."workouts"."title")) between 1 and 200 and length("app"."workouts"."title") <= 200),
	CONSTRAINT "workouts_notes_check" CHECK (length("app"."workouts"."notes") between 1 and 4000),
	CONSTRAINT "workouts_time_zone_check" CHECK (length("app"."workouts"."time_zone") between 1 and 64),
	CONSTRAINT "workouts_ended_at_check" CHECK ("app"."workouts"."ended_at" >= "app"."workouts"."started_at"),
	CONSTRAINT "workouts_source_check" CHECK ("app"."workouts"."source" in ('ios', 'watch', 'web')),
	CONSTRAINT "workouts_recording_mode_check" CHECK ("app"."workouts"."recording_mode" in ('watch_only', 'mirrored', 'phone_only', 'none')),
	CONSTRAINT "workouts_healthkit_save_owner_check" CHECK ("app"."workouts"."healthkit_save_owner" in ('watch', 'iphone', 'none')),
	CONSTRAINT "workouts_healthkit_status_check" CHECK ("app"."workouts"."healthkit_status" in ('recording', 'saved', 'lost')),
	CONSTRAINT "workouts_heart_rate_check" CHECK ("app"."workouts"."avg_heart_rate" between 0 and 300 and "app"."workouts"."max_heart_rate" between 0 and 300),
	CONSTRAINT "workouts_energy_kcal_check" CHECK ("app"."workouts"."energy_kcal" between 0 and 100000),
	CONSTRAINT "workouts_rpe_check" CHECK ("app"."workouts"."rpe" between 1 and 10)
);
--> statement-breakpoint
ALTER TABLE "app"."routine_folders" ADD CONSTRAINT "routine_folders_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."routines" ADD CONSTRAINT "routines_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."workout_exercises" ADD CONSTRAINT "workout_exercises_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."workout_exercises" ADD CONSTRAINT "workout_exercises_workout_id_user_id_workouts_id_user_id_fk" FOREIGN KEY ("workout_id","user_id") REFERENCES "app"."workouts"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."workout_sets" ADD CONSTRAINT "workout_sets_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."workout_sets" ADD CONSTRAINT "workout_sets_workout_exercise_id_user_id_workout_exercises_id_user_id_fk" FOREIGN KEY ("workout_exercise_id","user_id") REFERENCES "app"."workout_exercises"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."workouts" ADD CONSTRAINT "workouts_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "routine_folders_feed_idx" ON "app"."routine_folders" USING btree ("user_id","change_seq","id");--> statement-breakpoint
CREATE INDEX "routine_folders_purge_idx" ON "app"."routine_folders" USING btree ("deleted_at") WHERE "app"."routine_folders"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "routines_feed_idx" ON "app"."routines" USING btree ("user_id","change_seq","id");--> statement-breakpoint
CREATE INDEX "routines_purge_idx" ON "app"."routines" USING btree ("deleted_at") WHERE "app"."routines"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "workout_exercises_feed_idx" ON "app"."workout_exercises" USING btree ("user_id","change_seq","id");--> statement-breakpoint
CREATE INDEX "workout_exercises_purge_idx" ON "app"."workout_exercises" USING btree ("deleted_at") WHERE "app"."workout_exercises"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "workout_exercises_workout_id_idx" ON "app"."workout_exercises" USING btree ("workout_id");--> statement-breakpoint
CREATE INDEX "workout_exercises_exercise_id_idx" ON "app"."workout_exercises" USING btree ("user_id","exercise_id");--> statement-breakpoint
CREATE INDEX "workout_sets_feed_idx" ON "app"."workout_sets" USING btree ("user_id","change_seq","id");--> statement-breakpoint
CREATE INDEX "workout_sets_purge_idx" ON "app"."workout_sets" USING btree ("deleted_at") WHERE "app"."workout_sets"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "workout_sets_workout_exercise_id_idx" ON "app"."workout_sets" USING btree ("workout_exercise_id");--> statement-breakpoint
CREATE INDEX "workouts_feed_idx" ON "app"."workouts" USING btree ("user_id","change_seq","id");--> statement-breakpoint
CREATE INDEX "workouts_purge_idx" ON "app"."workouts" USING btree ("deleted_at") WHERE "app"."workouts"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "workouts_started_at_idx" ON "app"."workouts" USING btree ("user_id","started_at");