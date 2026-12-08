CREATE TABLE "app"."hevy_routines" (
	"user_id" uuid NOT NULL,
	"hevy_routine_id" text NOT NULL,
	"routine_id" uuid NOT NULL,
	"routine_version" bigint NOT NULL,
	"hevy_updated_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hevy_routines_user_id_hevy_routine_id_pk" PRIMARY KEY("user_id","hevy_routine_id"),
	CONSTRAINT "hevy_routines_hevy_routine_id_check" CHECK (length("app"."hevy_routines"."hevy_routine_id") between 1 and 100)
);
--> statement-breakpoint
ALTER TABLE "app"."hevy_routines" ADD CONSTRAINT "hevy_routines_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;