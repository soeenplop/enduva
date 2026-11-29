CREATE TABLE "app"."account_deletions" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "account_deletions_completed_after_requested_check" CHECK ("app"."account_deletions"."completed_at" is null or "app"."account_deletions"."completed_at" >= "app"."account_deletions"."requested_at")
);
--> statement-breakpoint
CREATE INDEX "account_deletions_pending_idx" ON "app"."account_deletions" USING btree ("requested_at") WHERE "app"."account_deletions"."completed_at" is null;