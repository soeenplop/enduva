CREATE TABLE "app"."body_metrics" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"value" double precision NOT NULL,
	"measured_at" timestamp with time zone NOT NULL,
	"time_zone" text NOT NULL,
	"source" text NOT NULL,
	"external_id" text,
	"version" bigint DEFAULT 1 NOT NULL,
	"change_seq" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "body_metrics_kind_check" CHECK ("app"."body_metrics"."kind" in ('weight', 'body_fat', 'waist', 'hip', 'chest', 'neck', 'upper_arm', 'thigh')),
	CONSTRAINT "body_metrics_value_check" CHECK (case "app"."body_metrics"."kind" when 'weight' then "app"."body_metrics"."value" between 20 and 400
        when 'body_fat' then "app"."body_metrics"."value" between 1 and 75 else "app"."body_metrics"."value" between 10 and 300 end),
	CONSTRAINT "body_metrics_time_zone_check" CHECK (length("app"."body_metrics"."time_zone") between 1 and 64),
	CONSTRAINT "body_metrics_source_check" CHECK ("app"."body_metrics"."source" in ('manual', 'healthkit')),
	CONSTRAINT "body_metrics_external_id_check" CHECK (("app"."body_metrics"."source" = 'healthkit') = ("app"."body_metrics"."external_id" is not null) and length("app"."body_metrics"."external_id") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "app"."body_metrics" ADD CONSTRAINT "body_metrics_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "body_metrics_feed_idx" ON "app"."body_metrics" USING btree ("user_id","change_seq","id");--> statement-breakpoint
CREATE INDEX "body_metrics_purge_idx" ON "app"."body_metrics" USING btree ("deleted_at") WHERE "app"."body_metrics"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "body_metrics_trend_idx" ON "app"."body_metrics" USING btree ("user_id","kind","measured_at");--> statement-breakpoint
CREATE UNIQUE INDEX "body_metrics_external_id_key" ON "app"."body_metrics" USING btree ("user_id","source","external_id");