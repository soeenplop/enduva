CREATE TABLE "app"."planned_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"date" date NOT NULL,
	"original_date" date,
	"sort_order" smallint DEFAULT 0 NOT NULL,
	"kind" text NOT NULL,
	"sport" text,
	"title" text,
	"notes" text,
	"targets" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"routine_id" uuid,
	"status" text DEFAULT 'planned' NOT NULL,
	"completed_activity_id" uuid,
	"completed_workout_id" uuid,
	"completion_source" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "planned_sessions_kind_check" CHECK ("app"."planned_sessions"."kind" in ('endurance', 'strength', 'rest')),
	CONSTRAINT "planned_sessions_sport_check" CHECK ("app"."planned_sessions"."sport" in ('run', 'ride', 'hike', 'swim_pool', 'swim_open_water')),
	CONSTRAINT "planned_sessions_kind_fields_check" CHECK (case "app"."planned_sessions"."kind"
        when 'endurance' then "app"."planned_sessions"."sport" is not null and "app"."planned_sessions"."routine_id" is null
        when 'strength' then "app"."planned_sessions"."sport" is null
        else "app"."planned_sessions"."sport" is null and "app"."planned_sessions"."routine_id" is null end),
	CONSTRAINT "planned_sessions_sort_order_check" CHECK ("app"."planned_sessions"."sort_order" between 0 and 100),
	CONSTRAINT "planned_sessions_text_check" CHECK (length(btrim("app"."planned_sessions"."title")) between 1 and 200 and length("app"."planned_sessions"."title") <= 200 and length("app"."planned_sessions"."notes") between 1 and 4000),
	CONSTRAINT "planned_sessions_targets_check" CHECK (jsonb_typeof("app"."planned_sessions"."targets") = 'object'),
	CONSTRAINT "planned_sessions_status_check" CHECK ("app"."planned_sessions"."status" in ('planned', 'done', 'skipped', 'moved')),
	CONSTRAINT "planned_sessions_moved_check" CHECK (("app"."planned_sessions"."status" = 'moved') <= ("app"."planned_sessions"."original_date" is not null)),
	CONSTRAINT "planned_sessions_completion_check" CHECK (("app"."planned_sessions"."completed_activity_id" is null or "app"."planned_sessions"."completed_workout_id" is null)
        and ("app"."planned_sessions"."completed_activity_id" is null or "app"."planned_sessions"."kind" = 'endurance')
        and ("app"."planned_sessions"."completed_workout_id" is null or "app"."planned_sessions"."kind" = 'strength')
        and (("app"."planned_sessions"."completed_activity_id" is not null or "app"."planned_sessions"."completed_workout_id" is not null) = ("app"."planned_sessions"."completion_source" is not null))
        and ("app"."planned_sessions"."completion_source" is null or "app"."planned_sessions"."status" = 'done'))
);
--> statement-breakpoint
CREATE TABLE "app"."training_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"goal" text,
	"focus" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"source" text NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "training_plans_id_user_id_key" UNIQUE("id","user_id"),
	CONSTRAINT "training_plans_name_check" CHECK (length(btrim("app"."training_plans"."name")) between 1 and 200 and length("app"."training_plans"."name") <= 200),
	CONSTRAINT "training_plans_goal_check" CHECK (length("app"."training_plans"."goal") between 1 and 2000),
	CONSTRAINT "training_plans_focus_check" CHECK ("app"."training_plans"."focus" in ('endurance', 'strength', 'hybrid')),
	CONSTRAINT "training_plans_status_check" CHECK ("app"."training_plans"."status" in ('active', 'completed', 'archived')),
	CONSTRAINT "training_plans_source_check" CHECK ("app"."training_plans"."source" in ('manual', 'ai')),
	CONSTRAINT "training_plans_dates_check" CHECK ("app"."training_plans"."end_date" >= "app"."training_plans"."start_date" and "app"."training_plans"."end_date" - "app"."training_plans"."start_date" < 366)
);
--> statement-breakpoint
ALTER TABLE "app"."planned_sessions" ADD CONSTRAINT "planned_sessions_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."planned_sessions" ADD CONSTRAINT "planned_sessions_plan_id_user_id_training_plans_id_user_id_fk" FOREIGN KEY ("plan_id","user_id") REFERENCES "app"."training_plans"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."training_plans" ADD CONSTRAINT "training_plans_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "planned_sessions_user_date_idx" ON "app"."planned_sessions" USING btree ("user_id","date");--> statement-breakpoint
CREATE INDEX "planned_sessions_plan_id_idx" ON "app"."planned_sessions" USING btree ("plan_id","date");--> statement-breakpoint
CREATE UNIQUE INDEX "planned_sessions_completed_activity_key" ON "app"."planned_sessions" USING btree ("completed_activity_id") WHERE "app"."planned_sessions"."completed_activity_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "planned_sessions_completed_workout_key" ON "app"."planned_sessions" USING btree ("completed_workout_id") WHERE "app"."planned_sessions"."completed_workout_id" is not null;--> statement-breakpoint
CREATE INDEX "training_plans_user_id_idx" ON "app"."training_plans" USING btree ("user_id","start_date");