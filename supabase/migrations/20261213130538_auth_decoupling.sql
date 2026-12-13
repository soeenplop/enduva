CREATE TABLE "app"."account_suspensions" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"suspended_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."auth_cutoff" (
	"singleton" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"issued_after" timestamp with time zone NOT NULL,
	CONSTRAINT "auth_cutoff_singleton_check" CHECK ("app"."auth_cutoff"."singleton")
);
--> statement-breakpoint
CREATE TABLE "app"."device_session_secrets" (
	"device_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"auth_session_id" uuid NOT NULL,
	"refresh_token_ciphertext" text NOT NULL,
	"end_requested_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."ended_sessions" (
	"session_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"ended_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."device_session_secrets" ADD CONSTRAINT "device_session_secrets_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "app"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."device_session_secrets" ADD CONSTRAINT "device_session_secrets_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."ended_sessions" ADD CONSTRAINT "ended_sessions_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "device_session_secrets_user_id_idx" ON "app"."device_session_secrets" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "device_session_secrets_end_requested_idx" ON "app"."device_session_secrets" USING btree ("end_requested_at") WHERE "app"."device_session_secrets"."end_requested_at" is not null;--> statement-breakpoint
CREATE INDEX "ended_sessions_user_id_idx" ON "app"."ended_sessions" USING btree ("user_id");