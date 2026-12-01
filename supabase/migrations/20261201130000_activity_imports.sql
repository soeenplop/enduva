CREATE TABLE "app"."activity_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text DEFAULT 'awaiting_upload' NOT NULL,
	"time_zone" text NOT NULL,
	"format" text,
	"error" text,
	"activity_id" uuid,
	"duplicate" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "activity_imports_status_check" CHECK ("app"."activity_imports"."status" in ('awaiting_upload', 'queued', 'parsing', 'done', 'failed')),
	CONSTRAINT "activity_imports_format_check" CHECK ("app"."activity_imports"."format" in ('fit', 'gpx', 'tcx')),
	CONSTRAINT "activity_imports_time_zone_check" CHECK (length("app"."activity_imports"."time_zone") between 1 and 64),
	CONSTRAINT "activity_imports_outcome_check" CHECK (("app"."activity_imports"."status" = 'failed') = ("app"."activity_imports"."error" is not null) and ("app"."activity_imports"."status" <> 'done' or "app"."activity_imports"."activity_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "app"."activity_imports" ADD CONSTRAINT "activity_imports_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activity_imports_user_id_idx" ON "app"."activity_imports" USING btree ("user_id","created_at");