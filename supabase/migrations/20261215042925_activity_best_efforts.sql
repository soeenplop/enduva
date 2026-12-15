CREATE TABLE "app"."activity_best_efforts" (
	"activity_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"sport" text NOT NULL,
	"distance_m" double precision NOT NULL,
	"elapsed_s" double precision NOT NULL,
	CONSTRAINT "activity_best_efforts_activity_id_distance_m_pk" PRIMARY KEY("activity_id","distance_m"),
	CONSTRAINT "activity_best_efforts_distance_check" CHECK ("app"."activity_best_efforts"."distance_m" > 0),
	CONSTRAINT "activity_best_efforts_elapsed_check" CHECK ("app"."activity_best_efforts"."elapsed_s" > 0)
);
--> statement-breakpoint
ALTER TABLE "app"."activity_best_efforts" ADD CONSTRAINT "activity_best_efforts_activity_id_activity_streams_activity_id_fk" FOREIGN KEY ("activity_id") REFERENCES "app"."activity_streams"("activity_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."activity_best_efforts" ADD CONSTRAINT "activity_best_efforts_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activity_best_efforts_lookup_idx" ON "app"."activity_best_efforts" USING btree ("user_id","sport","distance_m","elapsed_s");