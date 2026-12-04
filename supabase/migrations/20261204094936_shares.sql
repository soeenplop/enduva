CREATE TABLE "app"."activity_shares" (
	"activity_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"token" text NOT NULL,
	"include_route" boolean DEFAULT false NOT NULL,
	"include_heart_rate" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "activity_shares_token_check" CHECK (length("app"."activity_shares"."token") between 32 and 128 and "app"."activity_shares"."token" ~ '^[A-Za-z0-9_-]+$')
);
--> statement-breakpoint
CREATE TABLE "app"."privacy_zones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"label" text NOT NULL,
	"center_lat" double precision NOT NULL,
	"center_lng" double precision NOT NULL,
	"radius_m" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "privacy_zones_label_check" CHECK (length(btrim("app"."privacy_zones"."label")) between 1 and 80 and length("app"."privacy_zones"."label") <= 80),
	CONSTRAINT "privacy_zones_lat_check" CHECK ("app"."privacy_zones"."center_lat" between -90 and 90),
	CONSTRAINT "privacy_zones_lng_check" CHECK ("app"."privacy_zones"."center_lng" between -180 and 180),
	CONSTRAINT "privacy_zones_radius_m_check" CHECK ("app"."privacy_zones"."radius_m" between 100 and 5000)
);
--> statement-breakpoint
ALTER TABLE "app"."activity_shares" ADD CONSTRAINT "activity_shares_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."activity_shares" ADD CONSTRAINT "activity_shares_activity_id_user_id_activities_id_user_id_fk" FOREIGN KEY ("activity_id","user_id") REFERENCES "app"."activities"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."privacy_zones" ADD CONSTRAINT "privacy_zones_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "activity_shares_token_key" ON "app"."activity_shares" USING btree ("token");--> statement-breakpoint
CREATE INDEX "activity_shares_user_id_idx" ON "app"."activity_shares" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "privacy_zones_user_id_idx" ON "app"."privacy_zones" USING btree ("user_id","created_at");