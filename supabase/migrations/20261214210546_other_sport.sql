ALTER TABLE "app"."activities" DROP CONSTRAINT "activities_sport_check";--> statement-breakpoint
ALTER TABLE "app"."planned_sessions" DROP CONSTRAINT "planned_sessions_sport_check";--> statement-breakpoint
ALTER TABLE "app"."activities" ADD CONSTRAINT "activities_sport_check" CHECK ("app"."activities"."sport" in ('run', 'ride', 'hike', 'swim_pool', 'swim_open_water', 'other'));--> statement-breakpoint
ALTER TABLE "app"."planned_sessions" ADD CONSTRAINT "planned_sessions_sport_check" CHECK ("app"."planned_sessions"."sport" in ('run', 'ride', 'hike', 'swim_pool', 'swim_open_water', 'other'));