CREATE TABLE "app"."nutrition_goals" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"goal" text NOT NULL,
	"pace_kg_per_week" double precision NOT NULL,
	"activity_level" text NOT NULL,
	"dynamic_mode" text NOT NULL,
	"training_energy_factor" double precision,
	"protein_g_per_kg" double precision,
	"fat_share" double precision,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "nutrition_goals_goal_check" CHECK ("app"."nutrition_goals"."goal" in ('lose', 'maintain', 'gain')),
	CONSTRAINT "nutrition_goals_pace_check" CHECK ("app"."nutrition_goals"."pace_kg_per_week" between 0 and 1),
	CONSTRAINT "nutrition_goals_activity_level_check" CHECK ("app"."nutrition_goals"."activity_level" in ('sedentary', 'light', 'moderate', 'active', 'very_active')),
	CONSTRAINT "nutrition_goals_dynamic_mode_check" CHECK ("app"."nutrition_goals"."dynamic_mode" in ('off', 'partial', 'full')),
	CONSTRAINT "nutrition_goals_training_energy_factor_check" CHECK ("app"."nutrition_goals"."training_energy_factor" between 0 and 1),
	CONSTRAINT "nutrition_goals_protein_check" CHECK ("app"."nutrition_goals"."protein_g_per_kg" between 0.5 and 4),
	CONSTRAINT "nutrition_goals_fat_share_check" CHECK ("app"."nutrition_goals"."fat_share" between 0.1 and 0.6)
);
--> statement-breakpoint
ALTER TABLE "app"."nutrition_goals" ADD CONSTRAINT "nutrition_goals_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;