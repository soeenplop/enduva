ALTER TABLE "app"."consents" ADD COLUMN "granted_source" text;--> statement-breakpoint
ALTER TABLE "app"."consents" ADD COLUMN "revoked_source" text;--> statement-breakpoint
ALTER TABLE "app"."profiles" ADD COLUMN "goals" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."consents" ADD CONSTRAINT "consents_granted_source_check" CHECK ("app"."consents"."granted_source" in ('web', 'ios'));--> statement-breakpoint
ALTER TABLE "app"."consents" ADD CONSTRAINT "consents_revoked_source_check" CHECK ("app"."consents"."revoked_source" in ('web', 'ios'));--> statement-breakpoint
ALTER TABLE "app"."profiles" ADD CONSTRAINT "profiles_goals_check" CHECK ("app"."profiles"."goals" <@ array['endurance', 'strength', 'weight_loss', 'general_fitness']::text[]);