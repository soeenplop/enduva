CREATE TABLE "app"."workout_analyses" (
	"workout_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text NOT NULL,
	"text" text,
	"prompt" text,
	"model_id" text,
	"locale" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "workout_analyses_status_check" CHECK ("app"."workout_analyses"."status" in ('pending', 'ready', 'failed')),
	CONSTRAINT "workout_analyses_ready_check" CHECK ("app"."workout_analyses"."status" <> 'ready' or "app"."workout_analyses"."text" is not null)
);
--> statement-breakpoint
ALTER TABLE "app"."workout_analyses" ADD CONSTRAINT "workout_analyses_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."workout_analyses" ADD CONSTRAINT "workout_analyses_workout_id_user_id_workouts_id_user_id_fk" FOREIGN KEY ("workout_id","user_id") REFERENCES "app"."workouts"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workout_analyses_pending_idx" ON "app"."workout_analyses" USING btree ("requested_at") WHERE "app"."workout_analyses"."status" = 'pending';