CREATE TABLE "app"."ai_recognitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text NOT NULL,
	"photo" boolean NOT NULL,
	"input_text" text,
	"items" jsonb,
	"questions" jsonb,
	"answers" jsonb,
	"refined_items" jsonb,
	"error" text,
	"locale" text,
	"prompt" text,
	"model_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"claimed_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	CONSTRAINT "ai_recognitions_status_check" CHECK ("app"."ai_recognitions"."status" in ('awaiting_upload', 'pending', 'ready', 'failed')),
	CONSTRAINT "ai_recognitions_error_check" CHECK ("app"."ai_recognitions"."error" is null or "app"."ai_recognitions"."error" in ('upload_missing', 'photo_missing', 'invalid_photo', 'consent_required', 'output_invalid', 'internal_error')),
	CONSTRAINT "ai_recognitions_input_check" CHECK ("app"."ai_recognitions"."photo" or "app"."ai_recognitions"."input_text" is not null),
	CONSTRAINT "ai_recognitions_ready_check" CHECK ("app"."ai_recognitions"."status" <> 'ready' or "app"."ai_recognitions"."items" is not null),
	CONSTRAINT "ai_recognitions_failed_check" CHECK (("app"."ai_recognitions"."status" = 'failed') = ("app"."ai_recognitions"."error" is not null))
);
--> statement-breakpoint
ALTER TABLE "app"."ai_recognitions" ADD CONSTRAINT "ai_recognitions_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_recognitions_user_idx" ON "app"."ai_recognitions" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_recognitions_pending_idx" ON "app"."ai_recognitions" USING btree ("requested_at") WHERE "app"."ai_recognitions"."status" = 'pending';