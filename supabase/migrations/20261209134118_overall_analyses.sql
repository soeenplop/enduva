CREATE TABLE "app"."overall_analyses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text NOT NULL,
	"input_summary" jsonb,
	"output" jsonb,
	"locale" text,
	"prompt" text,
	"model_id" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "overall_analyses_status_check" CHECK ("app"."overall_analyses"."status" in ('pending', 'ready', 'failed')),
	CONSTRAINT "overall_analyses_ready_check" CHECK ("app"."overall_analyses"."status" <> 'ready' or ("app"."overall_analyses"."output" is not null and "app"."overall_analyses"."input_summary" is not null))
);
--> statement-breakpoint
ALTER TABLE "app"."overall_analyses" ADD CONSTRAINT "overall_analyses_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "overall_analyses_user_idx" ON "app"."overall_analyses" USING btree ("user_id","requested_at");--> statement-breakpoint
CREATE UNIQUE INDEX "overall_analyses_one_pending_key" ON "app"."overall_analyses" USING btree ("user_id") WHERE "app"."overall_analyses"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "overall_analyses_pending_idx" ON "app"."overall_analyses" USING btree ("requested_at") WHERE "app"."overall_analyses"."status" = 'pending';