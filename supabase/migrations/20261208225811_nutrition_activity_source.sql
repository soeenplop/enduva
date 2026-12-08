CREATE TABLE "app"."daily_active_energy" (
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"kcal" double precision NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "daily_active_energy_user_id_day_pk" PRIMARY KEY("user_id","day"),
	CONSTRAINT "daily_active_energy_kcal_check" CHECK ("app"."daily_active_energy"."kcal" between 0 and 20000)
);
--> statement-breakpoint
ALTER TABLE "app"."nutrition_goals" ADD COLUMN "activity_source" text DEFAULT 'estimate' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."nutrition_goals" ADD COLUMN "active_energy_share" double precision DEFAULT 0.7 NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."nutrition_goals" ADD COLUMN "active_energy_window_days" smallint DEFAULT 7 NOT NULL;--> statement-breakpoint
-- Hand-written (#496, owner decision): `off` goals estimate; `partial` and `full` measure today's active energy only
-- (n = 1), credited at 50 % and 100 %. Expand step: dynamic_mode and training_energy_factor stay for the API still
-- running during the rollout (it inserts without activity_source, which then defaults to estimate) and are dropped
-- in a later contract step.
UPDATE "app"."nutrition_goals" SET
  "activity_source" = case when "dynamic_mode" = 'off' then 'estimate' else 'measure' end,
  "active_energy_share" = case "dynamic_mode" when 'partial' then 0.5 when 'full' then 1 else 0.7 end,
  "active_energy_window_days" = case when "dynamic_mode" = 'off' then 7 else 1 end;--> statement-breakpoint
ALTER TABLE "app"."daily_active_energy" ADD CONSTRAINT "daily_active_energy_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."nutrition_goals" ADD CONSTRAINT "nutrition_goals_activity_source_check" CHECK ("app"."nutrition_goals"."activity_source" in ('estimate', 'measure'));--> statement-breakpoint
ALTER TABLE "app"."nutrition_goals" ADD CONSTRAINT "nutrition_goals_active_energy_share_check" CHECK ("app"."nutrition_goals"."active_energy_share" between 0 and 1);--> statement-breakpoint
ALTER TABLE "app"."nutrition_goals" ADD CONSTRAINT "nutrition_goals_active_energy_window_check" CHECK ("app"."nutrition_goals"."active_energy_window_days" between 1 and 7);