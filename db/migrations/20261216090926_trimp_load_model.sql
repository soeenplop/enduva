CREATE TABLE "app"."training_load_rebuild" (
	"user_id" uuid PRIMARY KEY NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."activity_load" DROP CONSTRAINT "activity_load_method_check";--> statement-breakpoint
ALTER TABLE "app"."workout_load" DROP CONSTRAINT "workout_load_method_check";--> statement-breakpoint
ALTER TABLE "app"."profiles" ADD COLUMN "load_model" text DEFAULT 'trimp' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."workout_load" ADD COLUMN "load_model" text;--> statement-breakpoint
ALTER TABLE "app"."training_load_rebuild" ADD CONSTRAINT "training_load_rebuild_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."activity_load" ADD CONSTRAINT "activity_load_method_check" CHECK ("app"."activity_load"."method" in ('trimp', 'hrtss', 'rtss', 'stss', 'srpe_if'));--> statement-breakpoint
ALTER TABLE "app"."profiles" ADD CONSTRAINT "profiles_load_model_check" CHECK ("app"."profiles"."load_model" in ('trimp', 'tss'));--> statement-breakpoint
ALTER TABLE "app"."workout_load" ADD CONSTRAINT "workout_load_load_model_check" CHECK ("app"."workout_load"."load_model" in ('trimp', 'tss'));--> statement-breakpoint
ALTER TABLE "app"."workout_load" ADD CONSTRAINT "workout_load_method_check" CHECK ("app"."workout_load"."method" in ('trimp', 'hrtss', 'rtss', 'stss', 'srpe_if'));--> statement-breakpoint

-- Load models (#699, ADR-0006 → Load models): the user's choice of scale, the stored model of workout loads, and a
-- one-off rebuild of every user's loads and series under the new rules (TRIMP^exp as the default, hrTSS for runs,
-- `1/τ` smoothing).

-- The user chooses the model in the settings (`PATCH /v1/me`); jobs may edit it like the other profile settings.
grant insert (load_model), update (load_model) on app.profiles to enduva_api;
grant update (load_model) on app.profiles to enduva_worker;

-- The model a workout load was computed under, so a switch marks it stale.
grant insert (load_model), update (load_model) on app.workout_load to enduva_api, enduva_worker;

-- app.training_load_rebuild: a marker per user whose loads and series the recompute job rebuilds from the start. Only
-- a migration that changes how loads are computed adds markers; no runtime role does. Like app.workout_load_backfill,
-- only the job that knows the new rules reads it, so the previous worker can't drain it during the deploy.

-- Every profile gets one, before row-level security is on: acting across users needs enduva_definer (BYPASSRLS), which
-- holds the insert only for this statement. The job works a user without sessions in no time.
grant insert on app.training_load_rebuild to enduva_definer;
set role enduva_definer;
insert into app.training_load_rebuild (user_id) select user_id from app.profiles on conflict do nothing;
set role enduva_owner;
revoke insert on app.training_load_rebuild from enduva_definer;

alter table app.training_load_rebuild enable row level security;
alter table app.training_load_rebuild force row level security;
create policy own_rows on app.training_load_rebuild for all to enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));
-- Acting for no user, the worker finds the users still to rebuild, then works each in their own transaction.
create policy worker_rebuild_scan on app.training_load_rebuild for select to enduva_worker
  using ((select app.current_user_id()) is null);

grant select, delete on app.training_load_rebuild to enduva_worker;
