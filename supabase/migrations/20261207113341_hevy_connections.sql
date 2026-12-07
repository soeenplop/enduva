CREATE TABLE "app"."hevy_connections" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"api_key_ciphertext" text NOT NULL,
	"webhook_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"webhook_token_hash" text NOT NULL,
	"imported_at" timestamp with time zone,
	"synced_at" timestamp with time zone,
	"events_since" timestamp with time zone,
	"sync_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hevy_connections_webhook_token_hash_check" CHECK ("app"."hevy_connections"."webhook_token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "hevy_connections_sync_error_check" CHECK ("app"."hevy_connections"."sync_error" in ('invalid_key', 'unavailable', 'internal_error')),
	CONSTRAINT "hevy_connections_api_key_ciphertext_check" CHECK (length("app"."hevy_connections"."api_key_ciphertext") between 1 and 1000)
);
--> statement-breakpoint
ALTER TABLE "app"."hevy_connections" ADD CONSTRAINT "hevy_connections_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "hevy_connections_webhook_id_key" ON "app"."hevy_connections" USING btree ("webhook_id");