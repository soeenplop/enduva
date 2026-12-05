CREATE TABLE "app"."exercise_translations" (
	"exercise_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"name" text NOT NULL,
	"aliases" text[] DEFAULT '{}' NOT NULL,
	"instructions" text[] DEFAULT '{}' NOT NULL,
	CONSTRAINT "exercise_translations_exercise_id_locale_pk" PRIMARY KEY("exercise_id","locale"),
	CONSTRAINT "exercise_translations_locale_check" CHECK ("app"."exercise_translations"."locale" in ('de', 'en')),
	CONSTRAINT "exercise_translations_name_check" CHECK (length(btrim("app"."exercise_translations"."name")) between 1 and 120 and length("app"."exercise_translations"."name") <= 120),
	CONSTRAINT "exercise_translations_size_check" CHECK (cardinality("app"."exercise_translations"."aliases") <= 20 and cardinality("app"."exercise_translations"."instructions") <= 50)
);
--> statement-breakpoint
CREATE TABLE "app"."exercises" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid,
	"slug" text,
	"type" text NOT NULL,
	"equipment" text NOT NULL,
	"primary_muscles" text[] DEFAULT '{}' NOT NULL,
	"secondary_muscles" text[] DEFAULT '{}' NOT NULL,
	"mechanic" text,
	"force" text,
	"source" text DEFAULT 'custom' NOT NULL,
	"source_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "exercises_type_check" CHECK ("app"."exercises"."type" in ('weight_reps', 'bodyweight_reps', 'weighted_bodyweight', 'assisted_bodyweight', 'duration', 'distance_duration')),
	CONSTRAINT "exercises_equipment_check" CHECK ("app"."exercises"."equipment" in ('none', 'barbell', 'dumbbell', 'kettlebell', 'machine', 'cable', 'bands', 'ez_bar', 'exercise_ball', 'medicine_ball', 'foam_roll', 'other')),
	CONSTRAINT "exercises_muscles_check" CHECK ("app"."exercises"."primary_muscles" <@ array['abdominals', 'abductors', 'adductors', 'biceps', 'calves', 'chest', 'forearms', 'glutes', 'hamstrings', 'lats', 'lower_back', 'middle_back', 'neck', 'quadriceps', 'shoulders', 'traps', 'triceps']::text[] and "app"."exercises"."secondary_muscles" <@ array['abdominals', 'abductors', 'adductors', 'biceps', 'calves', 'chest', 'forearms', 'glutes', 'hamstrings', 'lats', 'lower_back', 'middle_back', 'neck', 'quadriceps', 'shoulders', 'traps', 'triceps']::text[] and cardinality("app"."exercises"."primary_muscles") <= 17 and cardinality("app"."exercises"."secondary_muscles") <= 17),
	CONSTRAINT "exercises_mechanic_check" CHECK ("app"."exercises"."mechanic" in ('compound', 'isolation')),
	CONSTRAINT "exercises_force_check" CHECK ("app"."exercises"."force" in ('push', 'pull', 'static')),
	CONSTRAINT "exercises_source_check" CHECK ("app"."exercises"."source" in ('custom', 'free_exercise_db')),
	CONSTRAINT "exercises_owner_check" CHECK (case when "app"."exercises"."source" = 'custom' then "app"."exercises"."owner_user_id" is not null and "app"."exercises"."slug" is null and "app"."exercises"."source_id" is null
          else "app"."exercises"."owner_user_id" is null and "app"."exercises"."slug" is not null and "app"."exercises"."source_id" is not null end),
	CONSTRAINT "exercises_slug_check" CHECK ("app"."exercises"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length("app"."exercises"."slug") <= 120)
);
--> statement-breakpoint
ALTER TABLE "app"."exercise_translations" ADD CONSTRAINT "exercise_translations_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "app"."exercises"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."exercises" ADD CONSTRAINT "exercises_owner_user_id_profiles_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "exercises_slug_key" ON "app"."exercises" USING btree ("slug") WHERE "app"."exercises"."owner_user_id" is null;--> statement-breakpoint
CREATE INDEX "exercises_owner_user_id_idx" ON "app"."exercises" USING btree ("owner_user_id");