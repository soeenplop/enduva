ALTER TABLE "app"."nutrition_goals" DROP CONSTRAINT "nutrition_goals_dynamic_mode_check";--> statement-breakpoint
ALTER TABLE "app"."nutrition_goals" DROP CONSTRAINT "nutrition_goals_training_energy_factor_check";--> statement-breakpoint
ALTER TABLE "app"."nutrition_goals" DROP COLUMN "dynamic_mode";--> statement-breakpoint
ALTER TABLE "app"."nutrition_goals" DROP COLUMN "training_energy_factor";