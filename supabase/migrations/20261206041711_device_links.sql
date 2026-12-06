CREATE TABLE "app"."device_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"auth_session_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" timestamp with time zone DEFAULT now() + interval '2 minutes' NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_links_code_hash_check" CHECK ("app"."device_links"."code_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "device_links_expiry_check" CHECK ("app"."device_links"."expires_at" <= "app"."device_links"."created_at" + interval '10 minutes')
);
--> statement-breakpoint
ALTER TABLE "app"."device_links" ADD CONSTRAINT "device_links_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "device_links_user_id_idx" ON "app"."device_links" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_links_code_hash_key" ON "app"."device_links" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX "device_links_expires_at_idx" ON "app"."device_links" USING btree ("expires_at");