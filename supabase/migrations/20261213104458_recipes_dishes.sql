CREATE TABLE "app"."dishes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"change_seq" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recipe_id" uuid,
	"name" text NOT NULL,
	"ingredients" jsonb NOT NULL,
	"servings" double precision,
	"total_grams" double precision,
	"cooked_on" date NOT NULL,
	"finished" boolean DEFAULT false NOT NULL,
	CONSTRAINT "dishes_name_check" CHECK (length(btrim("app"."dishes"."name")) between 1 and 200 and length("app"."dishes"."name") <= 200),
	CONSTRAINT "dishes_ingredients_check" CHECK (jsonb_typeof("app"."dishes"."ingredients") = 'array' and jsonb_array_length("app"."dishes"."ingredients") <= 50),
	CONSTRAINT "dishes_servings_check" CHECK ("app"."dishes"."servings" > 0 and "app"."dishes"."servings" <= 100),
	CONSTRAINT "dishes_total_grams_check" CHECK ("app"."dishes"."total_grams" > 0 and "app"."dishes"."total_grams" <= 50000)
);
--> statement-breakpoint
CREATE TABLE "app"."recipes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"change_seq" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"ingredients" jsonb NOT NULL,
	"servings" double precision,
	"total_grams" double precision,
	CONSTRAINT "recipes_name_check" CHECK (length(btrim("app"."recipes"."name")) between 1 and 200 and length("app"."recipes"."name") <= 200),
	CONSTRAINT "recipes_ingredients_check" CHECK (jsonb_typeof("app"."recipes"."ingredients") = 'array' and jsonb_array_length("app"."recipes"."ingredients") <= 50),
	CONSTRAINT "recipes_servings_check" CHECK ("app"."recipes"."servings" > 0 and "app"."recipes"."servings" <= 100),
	CONSTRAINT "recipes_total_grams_check" CHECK ("app"."recipes"."total_grams" > 0 and "app"."recipes"."total_grams" <= 50000)
);
--> statement-breakpoint
ALTER TABLE "app"."diary_entries" ADD COLUMN "dish_id" uuid;--> statement-breakpoint
ALTER TABLE "app"."diary_entries" ADD COLUMN "dish_fraction" double precision;--> statement-breakpoint
ALTER TABLE "app"."dishes" ADD CONSTRAINT "dishes_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."recipes" ADD CONSTRAINT "recipes_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dishes_feed_idx" ON "app"."dishes" USING btree ("user_id","change_seq","id");--> statement-breakpoint
CREATE INDEX "dishes_purge_idx" ON "app"."dishes" USING btree ("deleted_at") WHERE "app"."dishes"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "dishes_cooked_on_idx" ON "app"."dishes" USING btree ("user_id","cooked_on");--> statement-breakpoint
CREATE INDEX "recipes_feed_idx" ON "app"."recipes" USING btree ("user_id","change_seq","id");--> statement-breakpoint
CREATE INDEX "recipes_purge_idx" ON "app"."recipes" USING btree ("deleted_at") WHERE "app"."recipes"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "diary_entries_dish_idx" ON "app"."diary_entries" USING btree ("user_id","dish_id") WHERE "app"."diary_entries"."dish_id" is not null;--> statement-breakpoint
ALTER TABLE "app"."diary_entries" ADD CONSTRAINT "diary_entries_dish_check" CHECK (("app"."diary_entries"."dish_id" is null) = ("app"."diary_entries"."dish_fraction" is null) and "app"."diary_entries"."dish_fraction" > 0 and "app"."diary_entries"."dish_fraction" <= 1
        and ("app"."diary_entries"."dish_id" is null or "app"."diary_entries"."food_source" is null));