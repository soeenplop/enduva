CREATE TABLE "app"."off_nutrients" (
	"barcode" text PRIMARY KEY NOT NULL,
	"values" jsonb NOT NULL,
	CONSTRAINT "off_nutrients_shape_check" CHECK (jsonb_typeof("app"."off_nutrients"."values") = 'object')
);
--> statement-breakpoint
CREATE TABLE "app"."off_products" (
	"barcode" text PRIMARY KEY NOT NULL,
	"brand" text,
	"quantity" text,
	"basis" text NOT NULL,
	"completeness" real,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"modified_at" timestamp with time zone,
	"imported_at" timestamp with time zone,
	CONSTRAINT "off_products_barcode_check" CHECK ("app"."off_products"."barcode" ~ '^[0-9]{8,14}$'),
	CONSTRAINT "off_products_brand_check" CHECK (length("app"."off_products"."brand") between 1 and 100),
	CONSTRAINT "off_products_quantity_check" CHECK (length("app"."off_products"."quantity") between 1 and 100),
	CONSTRAINT "off_products_basis_check" CHECK ("app"."off_products"."basis" in ('g', 'ml')),
	CONSTRAINT "off_products_completeness_check" CHECK ("app"."off_products"."completeness" between 0 and 1)
);
--> statement-breakpoint
CREATE TABLE "app"."off_servings" (
	"barcode" text NOT NULL,
	"unit" text NOT NULL,
	"grams" numeric(7, 2) NOT NULL,
	CONSTRAINT "off_servings_barcode_unit_pk" PRIMARY KEY("barcode","unit"),
	CONSTRAINT "off_servings_unit_check" CHECK ("app"."off_servings"."unit" in ('piece', 'slice', 'portion', 'cup', 'glass', 'tablespoon', 'teaspoon', 'handful')),
	CONSTRAINT "off_servings_grams_check" CHECK ("app"."off_servings"."grams" > 0 and "app"."off_servings"."grams" <= 5000)
);
--> statement-breakpoint
CREATE TABLE "app"."off_translations" (
	"barcode" text NOT NULL,
	"locale" text NOT NULL,
	"name" text NOT NULL,
	"search_key" text NOT NULL,
	CONSTRAINT "off_translations_barcode_locale_pk" PRIMARY KEY("barcode","locale"),
	CONSTRAINT "off_translations_locale_check" CHECK ("app"."off_translations"."locale" in ('de', 'en')),
	CONSTRAINT "off_translations_name_check" CHECK (length(btrim("app"."off_translations"."name")) between 1 and 200 and length("app"."off_translations"."name") <= 200),
	CONSTRAINT "off_translations_search_key_check" CHECK (length("app"."off_translations"."search_key") <= 400)
);
--> statement-breakpoint
ALTER TABLE "app"."off_nutrients" ADD CONSTRAINT "off_nutrients_barcode_off_products_barcode_fk" FOREIGN KEY ("barcode") REFERENCES "app"."off_products"("barcode") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."off_servings" ADD CONSTRAINT "off_servings_barcode_off_products_barcode_fk" FOREIGN KEY ("barcode") REFERENCES "app"."off_products"("barcode") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."off_translations" ADD CONSTRAINT "off_translations_barcode_off_products_barcode_fk" FOREIGN KEY ("barcode") REFERENCES "app"."off_products"("barcode") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "off_translations_search_key_trgm_idx" ON "app"."off_translations" USING gin (search_key extensions.gin_trgm_ops);