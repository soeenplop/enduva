ALTER TABLE "app"."ai_recognitions" ADD COLUMN "dishes" jsonb;--> statement-breakpoint
ALTER TABLE "app"."ai_recognitions" ADD COLUMN "refined_dishes" jsonb;--> statement-breakpoint
ALTER TABLE "app"."ai_recognitions" ADD COLUMN "estimate" jsonb;