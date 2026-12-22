ALTER TABLE "app"."training_plans" DROP CONSTRAINT "training_plans_status_check";--> statement-breakpoint
ALTER TABLE "app"."training_plans" ADD CONSTRAINT "training_plans_draft_check" CHECK ("app"."training_plans"."status" <> 'draft' or "app"."training_plans"."source" = 'ai');--> statement-breakpoint
ALTER TABLE "app"."training_plans" ADD CONSTRAINT "training_plans_status_check" CHECK ("app"."training_plans"."status" in ('draft', 'active', 'completed', 'archived'));--> statement-breakpoint

-- Plan drafts (#695): the AI plan generation saves its plan as a `draft` that the user accepts (`active`) or discards
-- (deleted). The existing grants already cover it: the API inserts `status`, updates it and deletes plans; row-level
-- security keeps drafts to their owner like every plan. Drafts are user data: the data export and the account
-- deletion take them like other plans.
