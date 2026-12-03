CREATE TABLE "app"."daily_training_load" (
	"user_id" uuid NOT NULL,
	"date" date NOT NULL,
	"load" double precision NOT NULL,
	"ctl" double precision NOT NULL,
	"atl" double precision NOT NULL,
	"tsb" double precision NOT NULL,
	CONSTRAINT "daily_training_load_user_id_date_pk" PRIMARY KEY("user_id","date")
);
--> statement-breakpoint
CREATE TABLE "app"."training_load_recompute" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"from_date" date NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."activity_load" ADD COLUMN "local_date" date;--> statement-breakpoint
ALTER TABLE "app"."daily_training_load" ADD CONSTRAINT "daily_training_load_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."training_load_recompute" ADD CONSTRAINT "training_load_recompute_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;