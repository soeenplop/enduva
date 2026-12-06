CREATE TABLE "app"."bls_foods" (
	"code" text PRIMARY KEY NOT NULL,
	"note" text,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bls_foods_code_check" CHECK ("app"."bls_foods"."code" ~ '^[A-Z][0-9A-Z]{6}$'),
	CONSTRAINT "bls_foods_note_check" CHECK (length("app"."bls_foods"."note") <= 1000)
);
--> statement-breakpoint
CREATE TABLE "app"."bls_nutrients" (
	"bls_code" text PRIMARY KEY NOT NULL,
	"values" jsonb NOT NULL,
	"qualifiers" jsonb DEFAULT '{}' NOT NULL,
	CONSTRAINT "bls_nutrients_shape_check" CHECK (jsonb_typeof("app"."bls_nutrients"."values") = 'object' and jsonb_typeof("app"."bls_nutrients"."qualifiers") = 'object')
);
--> statement-breakpoint
CREATE TABLE "app"."bls_servings" (
	"bls_code" text NOT NULL,
	"unit" text NOT NULL,
	"grams" numeric(7, 2) NOT NULL,
	CONSTRAINT "bls_servings_bls_code_unit_pk" PRIMARY KEY("bls_code","unit"),
	CONSTRAINT "bls_servings_unit_check" CHECK ("app"."bls_servings"."unit" in ('piece', 'slice', 'portion', 'cup', 'glass', 'tablespoon', 'teaspoon', 'handful')),
	CONSTRAINT "bls_servings_grams_check" CHECK ("app"."bls_servings"."grams" > 0 and "app"."bls_servings"."grams" <= 5000)
);
--> statement-breakpoint
CREATE TABLE "app"."bls_translations" (
	"bls_code" text NOT NULL,
	"locale" text NOT NULL,
	"name" text NOT NULL,
	"aliases" text[] DEFAULT '{}' NOT NULL,
	CONSTRAINT "bls_translations_bls_code_locale_pk" PRIMARY KEY("bls_code","locale"),
	CONSTRAINT "bls_translations_locale_check" CHECK ("app"."bls_translations"."locale" in ('de', 'en')),
	CONSTRAINT "bls_translations_name_check" CHECK (length(btrim("app"."bls_translations"."name")) between 1 and 200 and length("app"."bls_translations"."name") <= 200),
	CONSTRAINT "bls_translations_aliases_check" CHECK (cardinality("app"."bls_translations"."aliases") <= 10)
);
--> statement-breakpoint
ALTER TABLE "app"."bls_nutrients" ADD CONSTRAINT "bls_nutrients_bls_code_bls_foods_code_fk" FOREIGN KEY ("bls_code") REFERENCES "app"."bls_foods"("code") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."bls_servings" ADD CONSTRAINT "bls_servings_bls_code_bls_foods_code_fk" FOREIGN KEY ("bls_code") REFERENCES "app"."bls_foods"("code") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."bls_translations" ADD CONSTRAINT "bls_translations_bls_code_bls_foods_code_fk" FOREIGN KEY ("bls_code") REFERENCES "app"."bls_foods"("code") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bls_translations_name_trgm_idx" ON "app"."bls_translations" USING gin (lower(name) extensions.gin_trgm_ops);