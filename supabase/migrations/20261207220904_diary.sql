CREATE TABLE "app"."custom_foods" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"change_seq" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"brand" text,
	"basis" text NOT NULL,
	"nutrients" jsonb NOT NULL,
	"servings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"origin" text NOT NULL,
	CONSTRAINT "custom_foods_name_check" CHECK (length(btrim("app"."custom_foods"."name")) between 1 and 200 and length("app"."custom_foods"."name") <= 200),
	CONSTRAINT "custom_foods_brand_check" CHECK (length("app"."custom_foods"."brand") between 1 and 100),
	CONSTRAINT "custom_foods_basis_check" CHECK ("app"."custom_foods"."basis" in ('g', 'ml')),
	CONSTRAINT "custom_foods_nutrients_check" CHECK (jsonb_typeof("app"."custom_foods"."nutrients") = 'object'),
	CONSTRAINT "custom_foods_servings_check" CHECK (jsonb_typeof("app"."custom_foods"."servings") = 'array' and jsonb_array_length("app"."custom_foods"."servings") <= 10),
	CONSTRAINT "custom_foods_origin_check" CHECK ("app"."custom_foods"."origin" in ('manual', 'ai_estimate'))
);
--> statement-breakpoint
CREATE TABLE "app"."diary_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"change_seq" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"date" date NOT NULL,
	"meal" text NOT NULL,
	"food_source" text,
	"food_ref" text,
	"name" text,
	"amount" double precision,
	"amount_unit" text,
	"serving_unit" text,
	"serving_count" double precision,
	"nutrients" jsonb NOT NULL,
	"source" text NOT NULL,
	CONSTRAINT "diary_entries_meal_check" CHECK ("app"."diary_entries"."meal" in ('breakfast', 'lunch', 'dinner', 'snack')),
	CONSTRAINT "diary_entries_food_check" CHECK (("app"."diary_entries"."food_source" is null) = ("app"."diary_entries"."food_ref" is null)
        and ("app"."diary_entries"."food_source" is null or ("app"."diary_entries"."food_source" in ('bls', 'off', 'custom')
          and length("app"."diary_entries"."food_ref") between 1 and 64 and "app"."diary_entries"."name" is not null and "app"."diary_entries"."amount" is not null))),
	CONSTRAINT "diary_entries_name_check" CHECK (length(btrim("app"."diary_entries"."name")) between 1 and 200 and length("app"."diary_entries"."name") <= 200),
	CONSTRAINT "diary_entries_amount_check" CHECK (("app"."diary_entries"."amount" is null) = ("app"."diary_entries"."amount_unit" is null) and "app"."diary_entries"."amount" > 0 and "app"."diary_entries"."amount" <= 10000
        and "app"."diary_entries"."amount_unit" in ('g', 'ml')),
	CONSTRAINT "diary_entries_serving_check" CHECK (("app"."diary_entries"."serving_unit" is null) = ("app"."diary_entries"."serving_count" is null) and "app"."diary_entries"."serving_count" > 0 and "app"."diary_entries"."serving_count" <= 100
        and "app"."diary_entries"."serving_unit" in ('piece', 'slice', 'portion', 'cup', 'glass', 'tablespoon', 'teaspoon', 'handful')),
	CONSTRAINT "diary_entries_nutrients_check" CHECK (jsonb_typeof("app"."diary_entries"."nutrients") = 'object'),
	CONSTRAINT "diary_entries_source_check" CHECK ("app"."diary_entries"."source" in ('manual', 'barcode', 'ai_photo', 'ai_text'))
);
--> statement-breakpoint
CREATE TABLE "app"."favourite_foods" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"change_seq" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"food_source" text NOT NULL,
	"food_ref" text NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "favourite_foods_food_source_check" CHECK ("app"."favourite_foods"."food_source" in ('bls', 'off', 'custom')),
	CONSTRAINT "favourite_foods_food_ref_check" CHECK (length("app"."favourite_foods"."food_ref") between 1 and 64),
	CONSTRAINT "favourite_foods_name_check" CHECK (length(btrim("app"."favourite_foods"."name")) between 1 and 200 and length("app"."favourite_foods"."name") <= 200)
);
--> statement-breakpoint
CREATE TABLE "app"."water_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"change_seq" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"date" date NOT NULL,
	"amount_ml" double precision NOT NULL,
	CONSTRAINT "water_entries_amount_ml_check" CHECK ("app"."water_entries"."amount_ml" > 0 and "app"."water_entries"."amount_ml" <= 5000)
);
--> statement-breakpoint
ALTER TABLE "app"."custom_foods" ADD CONSTRAINT "custom_foods_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."diary_entries" ADD CONSTRAINT "diary_entries_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."favourite_foods" ADD CONSTRAINT "favourite_foods_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."water_entries" ADD CONSTRAINT "water_entries_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "custom_foods_feed_idx" ON "app"."custom_foods" USING btree ("user_id","change_seq","id");--> statement-breakpoint
CREATE INDEX "custom_foods_purge_idx" ON "app"."custom_foods" USING btree ("deleted_at") WHERE "app"."custom_foods"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "diary_entries_feed_idx" ON "app"."diary_entries" USING btree ("user_id","change_seq","id");--> statement-breakpoint
CREATE INDEX "diary_entries_purge_idx" ON "app"."diary_entries" USING btree ("deleted_at") WHERE "app"."diary_entries"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "diary_entries_date_idx" ON "app"."diary_entries" USING btree ("user_id","date");--> statement-breakpoint
CREATE INDEX "favourite_foods_feed_idx" ON "app"."favourite_foods" USING btree ("user_id","change_seq","id");--> statement-breakpoint
CREATE INDEX "favourite_foods_purge_idx" ON "app"."favourite_foods" USING btree ("deleted_at") WHERE "app"."favourite_foods"."deleted_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "favourite_foods_food_key" ON "app"."favourite_foods" USING btree ("user_id","food_source","food_ref") WHERE "app"."favourite_foods"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "water_entries_feed_idx" ON "app"."water_entries" USING btree ("user_id","change_seq","id");--> statement-breakpoint
CREATE INDEX "water_entries_purge_idx" ON "app"."water_entries" USING btree ("deleted_at") WHERE "app"."water_entries"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "water_entries_date_idx" ON "app"."water_entries" USING btree ("user_id","date");