CREATE TABLE "app"."activity_analyses" (
	"activity_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text NOT NULL,
	"text" text,
	"prompt" text,
	"model_id" text,
	"locale" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "activity_analyses_status_check" CHECK ("app"."activity_analyses"."status" in ('pending', 'ready', 'failed')),
	CONSTRAINT "activity_analyses_ready_check" CHECK ("app"."activity_analyses"."status" <> 'ready' or "app"."activity_analyses"."text" is not null)
);
--> statement-breakpoint
CREATE TABLE "app"."ai_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"feature" text NOT NULL,
	"prompt" text NOT NULL,
	"model_id" text NOT NULL,
	"input_tokens" integer NOT NULL,
	"output_tokens" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."activity_analyses" ADD CONSTRAINT "activity_analyses_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."activity_analyses" ADD CONSTRAINT "activity_analyses_activity_id_user_id_activities_id_user_id_fk" FOREIGN KEY ("activity_id","user_id") REFERENCES "app"."activities"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."ai_usage" ADD CONSTRAINT "ai_usage_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activity_analyses_pending_idx" ON "app"."activity_analyses" USING btree ("requested_at") WHERE "app"."activity_analyses"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "ai_usage_quota_idx" ON "app"."ai_usage" USING btree ("user_id","created_at");