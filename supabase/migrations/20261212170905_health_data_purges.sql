CREATE TABLE "app"."health_data_purges" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"purged_before" timestamp with time zone NOT NULL,
	"objects_removed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "app"."profiles" ADD COLUMN "height_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."health_data_purges" ADD CONSTRAINT "health_data_purges_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "health_data_purges_pending_idx" ON "app"."health_data_purges" USING btree ("user_id") WHERE "app"."health_data_purges"."objects_removed_at" is null;