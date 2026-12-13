ALTER TABLE "app"."training_plans" ADD COLUMN "ai_prompt" text;--> statement-breakpoint
ALTER TABLE "app"."training_plans" ADD COLUMN "ai_model" text;--> statement-breakpoint
ALTER TABLE "app"."training_plans" ADD CONSTRAINT "training_plans_ai_check" CHECK (case when "app"."training_plans"."source" = 'ai'
        then "app"."training_plans"."ai_prompt" is not null and "app"."training_plans"."ai_model" is not null
          and length("app"."training_plans"."ai_prompt") <= 200 and length("app"."training_plans"."ai_model") <= 200
        else "app"."training_plans"."ai_prompt" is null and "app"."training_plans"."ai_model" is null end);