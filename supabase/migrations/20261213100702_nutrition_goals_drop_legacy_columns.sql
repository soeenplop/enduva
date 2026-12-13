-- Contract step for #496 (#515, part 2): no running API version writes or reads these columns any more (#515a
-- stopped writing them and reconciled the settings). Their column grants go with them.
ALTER TABLE "app"."nutrition_goals" DROP CONSTRAINT "nutrition_goals_dynamic_mode_check";--> statement-breakpoint
ALTER TABLE "app"."nutrition_goals" DROP CONSTRAINT "nutrition_goals_training_energy_factor_check";--> statement-breakpoint
ALTER TABLE "app"."nutrition_goals" DROP COLUMN "dynamic_mode";--> statement-breakpoint
ALTER TABLE "app"."nutrition_goals" DROP COLUMN "training_energy_factor";