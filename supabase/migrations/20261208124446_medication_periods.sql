CREATE TABLE "app"."medication_periods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"substance" text NOT NULL,
	"custom_substance" text,
	"start_date" date NOT NULL,
	"end_date" date,
	"dose_amount" double precision NOT NULL,
	"dose_unit" text NOT NULL,
	"frequency" text NOT NULL,
	"effect" text NOT NULL,
	"effect_value" double precision,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "medication_periods_substance_check" CHECK ("app"."medication_periods"."substance" in ('semaglutide', 'tirzepatide', 'liraglutide', 'dulaglutide', 'other')),
	CONSTRAINT "medication_periods_custom_substance_check" CHECK (("app"."medication_periods"."substance" = 'other') = ("app"."medication_periods"."custom_substance" is not null)
        and ("app"."medication_periods"."custom_substance" is null or length(btrim("app"."medication_periods"."custom_substance")) between 1 and 80
          and length("app"."medication_periods"."custom_substance") <= 80)),
	CONSTRAINT "medication_periods_dates_check" CHECK ("app"."medication_periods"."end_date" is null or "app"."medication_periods"."end_date" >= "app"."medication_periods"."start_date"),
	CONSTRAINT "medication_periods_dose_amount_check" CHECK ("app"."medication_periods"."dose_amount" > 0 and "app"."medication_periods"."dose_amount" <= 10000),
	CONSTRAINT "medication_periods_dose_unit_check" CHECK ("app"."medication_periods"."dose_unit" in ('mg', 'mcg')),
	CONSTRAINT "medication_periods_frequency_check" CHECK ("app"."medication_periods"."frequency" in ('daily', 'weekly')),
	CONSTRAINT "medication_periods_effect_check" CHECK (case "app"."medication_periods"."effect"
        when 'none' then "app"."medication_periods"."effect_value" is null
        when 'fixed' then coalesce("app"."medication_periods"."effect_value" between -1500 and 1500, false)
        when 'percent' then coalesce("app"."medication_periods"."effect_value" between -50 and 50, false)
        else false end)
);
--> statement-breakpoint
ALTER TABLE "app"."medication_periods" ADD CONSTRAINT "medication_periods_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "medication_periods_user_id_idx" ON "app"."medication_periods" USING btree ("user_id","start_date");