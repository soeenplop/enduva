ALTER TABLE "app"."bls_servings" DROP CONSTRAINT "bls_servings_unit_check";--> statement-breakpoint
ALTER TABLE "app"."diary_entries" DROP CONSTRAINT "diary_entries_serving_check";--> statement-breakpoint
ALTER TABLE "app"."off_servings" DROP CONSTRAINT "off_servings_unit_check";--> statement-breakpoint
ALTER TABLE "app"."bls_servings" ADD CONSTRAINT "bls_servings_unit_check" CHECK ("app"."bls_servings"."unit" in ('piece', 'slice', 'portion', 'cup', 'glass', 'tablespoon', 'teaspoon', 'handful', 'package'));--> statement-breakpoint
ALTER TABLE "app"."diary_entries" ADD CONSTRAINT "diary_entries_serving_check" CHECK (("app"."diary_entries"."serving_unit" is null) = ("app"."diary_entries"."serving_count" is null) and "app"."diary_entries"."serving_count" > 0 and "app"."diary_entries"."serving_count" <= 100
        and "app"."diary_entries"."serving_unit" in ('piece', 'slice', 'portion', 'cup', 'glass', 'tablespoon', 'teaspoon', 'handful', 'package'));--> statement-breakpoint
ALTER TABLE "app"."off_servings" ADD CONSTRAINT "off_servings_unit_check" CHECK ("app"."off_servings"."unit" in ('piece', 'slice', 'portion', 'cup', 'glass', 'tablespoon', 'teaspoon', 'handful', 'package'));