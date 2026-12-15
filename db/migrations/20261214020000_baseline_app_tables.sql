CREATE TABLE "app"."account_deletions" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "account_deletions_completed_after_requested_check" CHECK ("app"."account_deletions"."completed_at" is null or "app"."account_deletions"."completed_at" >= "app"."account_deletions"."requested_at")
);
--> statement-breakpoint
CREATE TABLE "app"."account_suspensions" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"suspended_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."activities" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"sport" text NOT NULL,
	"sub_type" text,
	"started_at" timestamp with time zone NOT NULL,
	"time_zone" text NOT NULL,
	"duration_s" double precision NOT NULL,
	"moving_time_s" double precision,
	"distance_m" double precision,
	"elevation_gain_m" double precision,
	"avg_heart_rate" double precision,
	"max_heart_rate" double precision,
	"avg_speed_mps" double precision,
	"max_speed_mps" double precision,
	"avg_cadence" double precision,
	"energy_kcal" double precision,
	"rpe" smallint,
	"title" text,
	"description" text,
	"private_notes" text,
	"source" text NOT NULL,
	"external_id" text,
	"device" text,
	"laps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"change_seq" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "activities_id_user_id_key" UNIQUE("id","user_id"),
	CONSTRAINT "activities_sport_check" CHECK ("app"."activities"."sport" in ('run', 'ride', 'hike', 'swim_pool', 'swim_open_water', 'other')),
	CONSTRAINT "activities_source_check" CHECK ("app"."activities"."source" in ('healthkit', 'fit', 'gpx', 'tcx', 'manual')),
	CONSTRAINT "activities_sub_type_check" CHECK ("app"."activities"."sub_type" ~ '^[a-z][a-z0-9_]{0,31}$'),
	CONSTRAINT "activities_time_zone_check" CHECK (length("app"."activities"."time_zone") between 1 and 64),
	CONSTRAINT "activities_measures_check" CHECK ("app"."activities"."duration_s" >= 0 and "app"."activities"."moving_time_s" >= 0 and "app"."activities"."distance_m" >= 0 and "app"."activities"."elevation_gain_m" >= 0
          and "app"."activities"."avg_speed_mps" >= 0 and "app"."activities"."max_speed_mps" >= 0 and "app"."activities"."avg_cadence" >= 0 and "app"."activities"."energy_kcal" >= 0),
	CONSTRAINT "activities_heart_rate_check" CHECK ("app"."activities"."avg_heart_rate" between 0 and 300 and "app"."activities"."max_heart_rate" between 0 and 300),
	CONSTRAINT "activities_rpe_check" CHECK ("app"."activities"."rpe" between 1 and 10),
	CONSTRAINT "activities_text_check" CHECK (length("app"."activities"."title") <= 200 and length("app"."activities"."description") <= 4000 and length("app"."activities"."private_notes") <= 4000
          and length("app"."activities"."external_id") between 1 and 200 and length("app"."activities"."device") <= 200),
	CONSTRAINT "activities_laps_check" CHECK (jsonb_typeof("app"."activities"."laps") = 'array' and jsonb_array_length("app"."activities"."laps") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "app"."activity_analyses" (
	"activity_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text NOT NULL,
	"text" text,
	"prompt" text,
	"model_id" text,
	"locale" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "activity_analyses_status_check" CHECK ("app"."activity_analyses"."status" in ('pending', 'ready', 'failed')),
	CONSTRAINT "activity_analyses_ready_check" CHECK ("app"."activity_analyses"."status" <> 'ready' or "app"."activity_analyses"."text" is not null)
);
--> statement-breakpoint
CREATE TABLE "app"."activity_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text DEFAULT 'awaiting_upload' NOT NULL,
	"time_zone" text NOT NULL,
	"format" text,
	"error" text,
	"activity_id" uuid,
	"duplicate" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "activity_imports_status_check" CHECK ("app"."activity_imports"."status" in ('awaiting_upload', 'queued', 'parsing', 'done', 'failed')),
	CONSTRAINT "activity_imports_format_check" CHECK ("app"."activity_imports"."format" in ('fit', 'gpx', 'tcx')),
	CONSTRAINT "activity_imports_time_zone_check" CHECK (length("app"."activity_imports"."time_zone") between 1 and 64),
	CONSTRAINT "activity_imports_outcome_check" CHECK (("app"."activity_imports"."status" = 'failed') = ("app"."activity_imports"."error" is not null) and ("app"."activity_imports"."status" <> 'done' or "app"."activity_imports"."activity_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "app"."activity_load" (
	"activity_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"load_value" double precision,
	"method" text,
	"intensity_factor" double precision,
	"is_estimate" boolean DEFAULT false NOT NULL,
	"activity_version" bigint NOT NULL,
	"stream_revision" uuid,
	"local_date" date,
	"thresholds_version" text NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "activity_load_method_check" CHECK ("app"."activity_load"."method" in ('hrtss', 'rtss', 'stss', 'srpe_if')),
	CONSTRAINT "activity_load_value_check" CHECK (("app"."activity_load"."load_value" is null) = ("app"."activity_load"."method" is null) and ("app"."activity_load"."load_value" is null) = ("app"."activity_load"."intensity_factor" is null)
          and "app"."activity_load"."load_value" >= 0 and "app"."activity_load"."intensity_factor" >= 0),
	CONSTRAINT "activity_load_thresholds_version_check" CHECK (length("app"."activity_load"."thresholds_version") <= 1000)
);
--> statement-breakpoint
CREATE TABLE "app"."activity_shares" (
	"activity_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"token" text NOT NULL,
	"include_route" boolean DEFAULT false NOT NULL,
	"include_heart_rate" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "activity_shares_token_check" CHECK (length("app"."activity_shares"."token") between 32 and 128 and "app"."activity_shares"."token" ~ '^[A-Za-z0-9_-]+$')
);
--> statement-breakpoint
CREATE TABLE "app"."activity_streams" (
	"activity_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"sample_count" integer NOT NULL,
	"duration_s" double precision NOT NULL,
	"channels" text[] NOT NULL,
	"preview" jsonb NOT NULL,
	"route_polyline" text,
	"splits" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"best_efforts" jsonb,
	"revision" uuid DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "activity_streams_sample_count_check" CHECK ("app"."activity_streams"."sample_count" between 1 and 100000),
	CONSTRAINT "activity_streams_duration_check" CHECK ("app"."activity_streams"."duration_s" >= 0),
	CONSTRAINT "activity_streams_preview_check" CHECK (jsonb_typeof("app"."activity_streams"."preview") = 'object'),
	CONSTRAINT "activity_streams_splits_check" CHECK (jsonb_typeof("app"."activity_streams"."splits") = 'array'),
	CONSTRAINT "activity_streams_best_efforts_check" CHECK ("app"."activity_streams"."best_efforts" is null or jsonb_typeof("app"."activity_streams"."best_efforts") = 'array')
);
--> statement-breakpoint
CREATE TABLE "app"."ai_recognitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text NOT NULL,
	"photo" boolean NOT NULL,
	"input_text" text,
	"items" jsonb,
	"questions" jsonb,
	"answers" jsonb,
	"refined_items" jsonb,
	"dishes" jsonb,
	"refined_dishes" jsonb,
	"estimate" jsonb,
	"error" text,
	"locale" text,
	"prompt" text,
	"model_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"claimed_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	CONSTRAINT "ai_recognitions_status_check" CHECK ("app"."ai_recognitions"."status" in ('awaiting_upload', 'pending', 'ready', 'failed')),
	CONSTRAINT "ai_recognitions_error_check" CHECK ("app"."ai_recognitions"."error" is null or "app"."ai_recognitions"."error" in ('upload_missing', 'photo_missing', 'invalid_photo', 'consent_required', 'output_invalid', 'internal_error')),
	CONSTRAINT "ai_recognitions_input_check" CHECK ("app"."ai_recognitions"."photo" or "app"."ai_recognitions"."input_text" is not null),
	CONSTRAINT "ai_recognitions_ready_check" CHECK ("app"."ai_recognitions"."status" <> 'ready' or "app"."ai_recognitions"."items" is not null),
	CONSTRAINT "ai_recognitions_failed_check" CHECK (("app"."ai_recognitions"."status" = 'failed') = ("app"."ai_recognitions"."error" is not null))
);
--> statement-breakpoint
CREATE TABLE "app"."ai_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"feature" text NOT NULL,
	"prompt" text NOT NULL,
	"model_id" text NOT NULL,
	"input_tokens" integer NOT NULL,
	"output_tokens" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."apple_tokens" (
	"user_id" uuid NOT NULL,
	"client_id" text NOT NULL,
	"refresh_token_ciphertext" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "apple_tokens_user_id_client_id_pk" PRIMARY KEY("user_id","client_id")
);
--> statement-breakpoint
CREATE TABLE "app"."auth_cutoff" (
	"singleton" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"issued_after" timestamp with time zone NOT NULL,
	CONSTRAINT "auth_cutoff_singleton_check" CHECK ("app"."auth_cutoff"."singleton")
);
--> statement-breakpoint
CREATE TABLE "app"."body_metrics" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"value" double precision NOT NULL,
	"measured_at" timestamp with time zone NOT NULL,
	"time_zone" text NOT NULL,
	"source" text NOT NULL,
	"external_id" text,
	"version" bigint DEFAULT 1 NOT NULL,
	"change_seq" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "body_metrics_kind_check" CHECK ("app"."body_metrics"."kind" in ('weight', 'body_fat', 'waist', 'hip', 'chest', 'neck', 'upper_arm', 'thigh')),
	CONSTRAINT "body_metrics_value_check" CHECK (case "app"."body_metrics"."kind" when 'weight' then "app"."body_metrics"."value" between 20 and 400
        when 'body_fat' then "app"."body_metrics"."value" between 1 and 75 else "app"."body_metrics"."value" between 10 and 300 end),
	CONSTRAINT "body_metrics_time_zone_check" CHECK (length("app"."body_metrics"."time_zone") between 1 and 64),
	CONSTRAINT "body_metrics_source_check" CHECK ("app"."body_metrics"."source" in ('manual', 'healthkit')),
	CONSTRAINT "body_metrics_external_id_check" CHECK (("app"."body_metrics"."source" = 'healthkit') = ("app"."body_metrics"."external_id" is not null) and length("app"."body_metrics"."external_id") between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "app"."coach_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"tool" text NOT NULL,
	"card" jsonb NOT NULL,
	"rows" jsonb NOT NULL,
	"undone_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "coach_changes_rows_check" CHECK (jsonb_typeof("app"."coach_changes"."rows") = 'array')
);
--> statement-breakpoint
CREATE TABLE "app"."coach_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"sender" text NOT NULL,
	"text" text NOT NULL,
	"tools" jsonb,
	"prompt" text,
	"model_id" text,
	"nutrition" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coach_messages_id_user_key" UNIQUE("id","user_id"),
	CONSTRAINT "coach_messages_sender_check" CHECK ("app"."coach_messages"."sender" in ('user', 'assistant')),
	CONSTRAINT "coach_messages_text_check" CHECK (length("app"."coach_messages"."text") <= 20000)
);
--> statement-breakpoint
CREATE TABLE "app"."consents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"consent_version" text NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"granted_source" text,
	"revoked_source" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "consents_granted_source_check" CHECK ("app"."consents"."granted_source" in ('web', 'ios')),
	CONSTRAINT "consents_revoked_source_check" CHECK ("app"."consents"."revoked_source" in ('web', 'ios')),
	CONSTRAINT "consents_purpose_check" CHECK ("app"."consents"."purpose" in ('health_data', 'ai_nutrition', 'ai_coach')),
	CONSTRAINT "consents_revoked_after_granted_check" CHECK ("app"."consents"."revoked_at" is null or "app"."consents"."revoked_at" >= "app"."consents"."granted_at")
);
--> statement-breakpoint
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
CREATE TABLE "app"."daily_active_energy" (
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"kcal" double precision,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resting_kcal" double precision,
	CONSTRAINT "daily_active_energy_user_id_day_pk" PRIMARY KEY("user_id","day"),
	CONSTRAINT "daily_active_energy_kcal_check" CHECK ("app"."daily_active_energy"."kcal" between 0 and 20000),
	CONSTRAINT "daily_active_energy_resting_check" CHECK ("app"."daily_active_energy"."resting_kcal" > 0 and "app"."daily_active_energy"."resting_kcal" <= 20000)
);
--> statement-breakpoint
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
CREATE TABLE "app"."data_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	CONSTRAINT "data_exports_status_check" CHECK ("app"."data_exports"."status" in ('pending', 'ready', 'failed', 'expired')),
	CONSTRAINT "data_exports_ready_expires_check" CHECK ("app"."data_exports"."status" <> 'ready' or "app"."data_exports"."expires_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "app"."device_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"auth_session_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" timestamp with time zone DEFAULT now() + interval '2 minutes' NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_links_code_hash_check" CHECK ("app"."device_links"."code_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "device_links_expiry_check" CHECK ("app"."device_links"."expires_at" <= "app"."device_links"."created_at" + interval '10 minutes')
);
--> statement-breakpoint
CREATE TABLE "app"."device_session_secrets" (
	"device_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"auth_session_id" uuid NOT NULL,
	"refresh_token_ciphertext" text NOT NULL,
	"end_requested_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text,
	"auth_session_id" uuid NOT NULL,
	"last_seen_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "devices_kind_check" CHECK ("app"."devices"."kind" in ('iphone', 'watch', 'web'))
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
	"dish_id" uuid,
	"dish_fraction" double precision,
	CONSTRAINT "diary_entries_meal_check" CHECK ("app"."diary_entries"."meal" in ('breakfast', 'lunch', 'dinner', 'snack')),
	CONSTRAINT "diary_entries_food_check" CHECK (("app"."diary_entries"."food_source" is null) = ("app"."diary_entries"."food_ref" is null)
        and ("app"."diary_entries"."food_source" is null or ("app"."diary_entries"."food_source" in ('bls', 'off', 'custom')
          and length("app"."diary_entries"."food_ref") between 1 and 64 and "app"."diary_entries"."name" is not null and "app"."diary_entries"."amount" is not null))),
	CONSTRAINT "diary_entries_name_check" CHECK (length(btrim("app"."diary_entries"."name")) between 1 and 200 and length("app"."diary_entries"."name") <= 200),
	CONSTRAINT "diary_entries_amount_check" CHECK (("app"."diary_entries"."amount" is null) = ("app"."diary_entries"."amount_unit" is null) and "app"."diary_entries"."amount" > 0 and "app"."diary_entries"."amount" <= 10000
        and "app"."diary_entries"."amount_unit" in ('g', 'ml')),
	CONSTRAINT "diary_entries_serving_check" CHECK (("app"."diary_entries"."serving_unit" is null) = ("app"."diary_entries"."serving_count" is null) and "app"."diary_entries"."serving_count" > 0 and "app"."diary_entries"."serving_count" <= 100
        and "app"."diary_entries"."serving_unit" in ('piece', 'slice', 'portion', 'cup', 'glass', 'tablespoon', 'teaspoon', 'handful', 'package')),
	CONSTRAINT "diary_entries_nutrients_check" CHECK (jsonb_typeof("app"."diary_entries"."nutrients") = 'object'),
	CONSTRAINT "diary_entries_source_check" CHECK ("app"."diary_entries"."source" in ('manual', 'barcode', 'ai_photo', 'ai_text')),
	CONSTRAINT "diary_entries_dish_check" CHECK (("app"."diary_entries"."dish_id" is null) = ("app"."diary_entries"."dish_fraction" is null) and "app"."diary_entries"."dish_fraction" > 0 and "app"."diary_entries"."dish_fraction" <= 1
        and ("app"."diary_entries"."dish_id" is null or "app"."diary_entries"."food_source" is null))
);
--> statement-breakpoint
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
CREATE TABLE "app"."ended_sessions" (
	"session_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"ended_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."entitlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"tier" text NOT NULL,
	"source" text NOT NULL,
	"external_id" text,
	"valid_from" timestamp with time zone DEFAULT now() NOT NULL,
	"valid_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "entitlements_tier_check" CHECK ("app"."entitlements"."tier" in ('free', 'premium')),
	CONSTRAINT "entitlements_source_check" CHECK ("app"."entitlements"."source" in ('manual', 'app_store', 'web')),
	CONSTRAINT "entitlements_validity_check" CHECK ("app"."entitlements"."valid_until" is null or "app"."entitlements"."valid_until" > "app"."entitlements"."valid_from")
);
--> statement-breakpoint
CREATE TABLE "app"."exercise_translations" (
	"exercise_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"name" text NOT NULL,
	"aliases" text[] DEFAULT '{}' NOT NULL,
	"instructions" text[] DEFAULT '{}' NOT NULL,
	CONSTRAINT "exercise_translations_exercise_id_locale_pk" PRIMARY KEY("exercise_id","locale"),
	CONSTRAINT "exercise_translations_locale_check" CHECK ("app"."exercise_translations"."locale" in ('de', 'en')),
	CONSTRAINT "exercise_translations_name_check" CHECK (length(btrim("app"."exercise_translations"."name")) between 1 and 120 and length("app"."exercise_translations"."name") <= 120),
	CONSTRAINT "exercise_translations_size_check" CHECK (cardinality("app"."exercise_translations"."aliases") <= 20 and cardinality("app"."exercise_translations"."instructions") <= 50)
);
--> statement-breakpoint
CREATE TABLE "app"."exercises" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid,
	"slug" text,
	"type" text NOT NULL,
	"equipment" text NOT NULL,
	"primary_muscles" text[] DEFAULT '{}' NOT NULL,
	"secondary_muscles" text[] DEFAULT '{}' NOT NULL,
	"mechanic" text,
	"force" text,
	"source" text DEFAULT 'custom' NOT NULL,
	"source_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "exercises_type_check" CHECK ("app"."exercises"."type" in ('weight_reps', 'bodyweight_reps', 'weighted_bodyweight', 'assisted_bodyweight', 'duration', 'distance_duration')),
	CONSTRAINT "exercises_equipment_check" CHECK ("app"."exercises"."equipment" in ('none', 'barbell', 'dumbbell', 'kettlebell', 'machine', 'cable', 'bands', 'ez_bar', 'exercise_ball', 'medicine_ball', 'foam_roll', 'other')),
	CONSTRAINT "exercises_muscles_check" CHECK ("app"."exercises"."primary_muscles" <@ array['abdominals', 'abductors', 'adductors', 'biceps', 'calves', 'chest', 'forearms', 'glutes', 'hamstrings', 'lats', 'lower_back', 'middle_back', 'neck', 'quadriceps', 'shoulders', 'traps', 'triceps']::text[] and "app"."exercises"."secondary_muscles" <@ array['abdominals', 'abductors', 'adductors', 'biceps', 'calves', 'chest', 'forearms', 'glutes', 'hamstrings', 'lats', 'lower_back', 'middle_back', 'neck', 'quadriceps', 'shoulders', 'traps', 'triceps']::text[] and cardinality("app"."exercises"."primary_muscles") <= 17 and cardinality("app"."exercises"."secondary_muscles") <= 17),
	CONSTRAINT "exercises_mechanic_check" CHECK ("app"."exercises"."mechanic" in ('compound', 'isolation')),
	CONSTRAINT "exercises_force_check" CHECK ("app"."exercises"."force" in ('push', 'pull', 'static')),
	CONSTRAINT "exercises_source_check" CHECK ("app"."exercises"."source" in ('custom', 'free_exercise_db')),
	CONSTRAINT "exercises_owner_check" CHECK (case when "app"."exercises"."source" = 'custom' then "app"."exercises"."owner_user_id" is not null and "app"."exercises"."slug" is null and "app"."exercises"."source_id" is null
          else "app"."exercises"."owner_user_id" is null and "app"."exercises"."slug" is not null and "app"."exercises"."source_id" is not null end),
	CONSTRAINT "exercises_slug_check" CHECK ("app"."exercises"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length("app"."exercises"."slug") <= 120)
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
CREATE TABLE "app"."health_data_purges" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"purged_before" timestamp with time zone NOT NULL,
	"objects_removed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "app"."hevy_connections" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"api_key_ciphertext" text NOT NULL,
	"webhook_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"webhook_token_hash" text NOT NULL,
	"imported_at" timestamp with time zone,
	"synced_at" timestamp with time zone,
	"events_since" timestamp with time zone,
	"sync_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hevy_connections_webhook_token_hash_check" CHECK ("app"."hevy_connections"."webhook_token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "hevy_connections_sync_error_check" CHECK ("app"."hevy_connections"."sync_error" in ('invalid_key', 'unavailable', 'internal_error')),
	CONSTRAINT "hevy_connections_api_key_ciphertext_check" CHECK (length("app"."hevy_connections"."api_key_ciphertext") between 1 and 1000)
);
--> statement-breakpoint
CREATE TABLE "app"."hevy_exercises" (
	"user_id" uuid NOT NULL,
	"template_id" text NOT NULL,
	"exercise_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hevy_exercises_user_id_template_id_pk" PRIMARY KEY("user_id","template_id"),
	CONSTRAINT "hevy_exercises_template_id_check" CHECK (length("app"."hevy_exercises"."template_id") between 1 and 100)
);
--> statement-breakpoint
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
CREATE TABLE "app"."hevy_workouts" (
	"user_id" uuid NOT NULL,
	"hevy_workout_id" text NOT NULL,
	"workout_id" uuid NOT NULL,
	"hevy_updated_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hevy_workouts_user_id_hevy_workout_id_pk" PRIMARY KEY("user_id","hevy_workout_id"),
	CONSTRAINT "hevy_workouts_hevy_workout_id_check" CHECK (length("app"."hevy_workouts"."hevy_workout_id") between 1 and 100)
);
--> statement-breakpoint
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
CREATE TABLE "app"."nutrition_goals" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"goal" text NOT NULL,
	"pace_kg_per_week" double precision NOT NULL,
	"activity_source" text DEFAULT 'estimate' NOT NULL,
	"activity_level" text NOT NULL,
	"active_energy_share" double precision DEFAULT 0.7 NOT NULL,
	"active_energy_window_days" smallint DEFAULT 7 NOT NULL,
	"protein_g_per_kg" double precision,
	"fat_share" double precision,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "nutrition_goals_goal_check" CHECK ("app"."nutrition_goals"."goal" in ('lose', 'maintain', 'gain')),
	CONSTRAINT "nutrition_goals_pace_check" CHECK ("app"."nutrition_goals"."pace_kg_per_week" between 0 and 1),
	CONSTRAINT "nutrition_goals_activity_level_check" CHECK ("app"."nutrition_goals"."activity_level" in ('sedentary', 'light', 'moderate', 'active', 'very_active')),
	CONSTRAINT "nutrition_goals_activity_source_check" CHECK ("app"."nutrition_goals"."activity_source" in ('estimate', 'measure')),
	CONSTRAINT "nutrition_goals_active_energy_share_check" CHECK ("app"."nutrition_goals"."active_energy_share" between 0 and 1),
	CONSTRAINT "nutrition_goals_active_energy_window_check" CHECK ("app"."nutrition_goals"."active_energy_window_days" between 1 and 7),
	CONSTRAINT "nutrition_goals_protein_check" CHECK ("app"."nutrition_goals"."protein_g_per_kg" between 0.5 and 4),
	CONSTRAINT "nutrition_goals_fat_share_check" CHECK ("app"."nutrition_goals"."fat_share" between 0.1 and 0.6)
);
--> statement-breakpoint
CREATE TABLE "app"."overall_analyses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text NOT NULL,
	"input_summary" jsonb,
	"output" jsonb,
	"locale" text,
	"prompt" text,
	"model_id" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "overall_analyses_status_check" CHECK ("app"."overall_analyses"."status" in ('pending', 'ready', 'failed')),
	CONSTRAINT "overall_analyses_ready_check" CHECK ("app"."overall_analyses"."status" <> 'ready' or ("app"."overall_analyses"."output" is not null and "app"."overall_analyses"."input_summary" is not null))
);
--> statement-breakpoint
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
	CONSTRAINT "planned_sessions_sport_check" CHECK ("app"."planned_sessions"."sport" in ('run', 'ride', 'hike', 'swim_pool', 'swim_open_water', 'other')),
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
CREATE TABLE "app"."privacy_zones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"label" text NOT NULL,
	"center_lat" double precision NOT NULL,
	"center_lng" double precision NOT NULL,
	"radius_m" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "privacy_zones_label_check" CHECK (length(btrim("app"."privacy_zones"."label")) between 1 and 80 and length("app"."privacy_zones"."label") <= 80),
	CONSTRAINT "privacy_zones_lat_check" CHECK ("app"."privacy_zones"."center_lat" between -90 and 90),
	CONSTRAINT "privacy_zones_lng_check" CHECK ("app"."privacy_zones"."center_lng" between -180 and 180),
	CONSTRAINT "privacy_zones_radius_m_check" CHECK ("app"."privacy_zones"."radius_m" between 100 and 5000)
);
--> statement-breakpoint
CREATE TABLE "app"."profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"display_name" text,
	"avatar_path" text,
	"birth_date" date,
	"sex" text,
	"height_cm" real,
	"height_updated_at" timestamp with time zone,
	"locale" text DEFAULT 'de' NOT NULL,
	"locale_set_at" timestamp with time zone,
	"time_zone" text DEFAULT 'Europe/Berlin' NOT NULL,
	"role" text DEFAULT 'user' NOT NULL,
	"onboarding_completed_at" timestamp with time zone,
	"goals" text[] DEFAULT '{}' NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"food_search" jsonb DEFAULT '{"country":"DACH","retailers":[]}'::jsonb NOT NULL,
	CONSTRAINT "profiles_sex_check" CHECK ("app"."profiles"."sex" in ('female', 'male')),
	CONSTRAINT "profiles_height_cm_check" CHECK ("app"."profiles"."height_cm" between 50 and 300),
	CONSTRAINT "profiles_locale_check" CHECK ("app"."profiles"."locale" in ('de', 'en')),
	CONSTRAINT "profiles_role_check" CHECK ("app"."profiles"."role" in ('user', 'admin')),
	CONSTRAINT "profiles_goals_check" CHECK ("app"."profiles"."goals" <@ array['endurance', 'strength', 'weight_loss', 'general_fitness']::text[])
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
CREATE TABLE "app"."routine_folders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"change_seq" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "routine_folders_name_check" CHECK (length(btrim("app"."routine_folders"."name")) between 1 and 100 and length("app"."routine_folders"."name") <= 100)
);
--> statement-breakpoint
CREATE TABLE "app"."routines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"change_seq" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"folder_id" uuid,
	"name" text NOT NULL,
	"notes" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"exercises" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "routines_name_check" CHECK (length(btrim("app"."routines"."name")) between 1 and 100 and length("app"."routines"."name") <= 100),
	CONSTRAINT "routines_notes_check" CHECK (length("app"."routines"."notes") between 1 and 4000),
	CONSTRAINT "routines_exercises_check" CHECK (jsonb_typeof("app"."routines"."exercises") = 'array' and jsonb_array_length("app"."routines"."exercises") <= 50)
);
--> statement-breakpoint
CREATE TABLE "app"."sync_entities" (
	"name" text PRIMARY KEY NOT NULL,
	CONSTRAINT "sync_entities_name_check" CHECK ("app"."sync_entities"."name" ~ '^[a-z][a-z0-9_]{0,62}$')
);
--> statement-breakpoint
CREATE TABLE "app"."sync_mutations" (
	"user_id" uuid NOT NULL,
	"mutation_id" uuid NOT NULL,
	"entity" text,
	"entity_id" uuid NOT NULL,
	"op" text NOT NULL,
	"base_version" bigint,
	"status" text NOT NULL,
	"result_version" bigint,
	"reason" text,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sync_mutations_user_id_mutation_id_pk" PRIMARY KEY("user_id","mutation_id"),
	CONSTRAINT "sync_mutations_op_check" CHECK ("app"."sync_mutations"."op" in ('upsert', 'delete', 'restore')),
	CONSTRAINT "sync_mutations_status_check" CHECK ("app"."sync_mutations"."status" in ('applied', 'conflict', 'gone', 'rejected')),
	CONSTRAINT "sync_mutations_reason_check" CHECK (("app"."sync_mutations"."status" = 'rejected') = ("app"."sync_mutations"."reason" is not null)),
	CONSTRAINT "sync_mutations_reason_code_check" CHECK ("app"."sync_mutations"."reason" in ('unknown_entity', 'invalid_payload', 'id_conflict', 'constraint_violation', 'consent_required')),
	CONSTRAINT "sync_mutations_entity_check" CHECK (("app"."sync_mutations"."entity" is null) = ("app"."sync_mutations"."reason" is not distinct from 'unknown_entity'))
);
--> statement-breakpoint
CREATE TABLE "app"."sync_state" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"last_seq" bigint DEFAULT 0 NOT NULL,
	"seq_xact" bigint,
	"purged_seq" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "sync_state_seq_check" CHECK ("app"."sync_state"."purged_seq" >= 0 and "app"."sync_state"."purged_seq" <= "app"."sync_state"."last_seq")
);
--> statement-breakpoint
CREATE TABLE "app"."training_load_recompute" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"from_date" date NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL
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
	"ai_prompt" text,
	"ai_model" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "training_plans_id_user_id_key" UNIQUE("id","user_id"),
	CONSTRAINT "training_plans_name_check" CHECK (length(btrim("app"."training_plans"."name")) between 1 and 200 and length("app"."training_plans"."name") <= 200),
	CONSTRAINT "training_plans_goal_check" CHECK (length("app"."training_plans"."goal") between 1 and 2000),
	CONSTRAINT "training_plans_focus_check" CHECK ("app"."training_plans"."focus" in ('endurance', 'strength', 'hybrid')),
	CONSTRAINT "training_plans_status_check" CHECK ("app"."training_plans"."status" in ('active', 'completed', 'archived')),
	CONSTRAINT "training_plans_source_check" CHECK ("app"."training_plans"."source" in ('manual', 'ai')),
	CONSTRAINT "training_plans_ai_check" CHECK (case when "app"."training_plans"."source" = 'ai'
        then "app"."training_plans"."ai_prompt" is not null and "app"."training_plans"."ai_model" is not null
          and length("app"."training_plans"."ai_prompt") <= 200 and length("app"."training_plans"."ai_model") <= 200
        else "app"."training_plans"."ai_prompt" is null and "app"."training_plans"."ai_model" is null end),
	CONSTRAINT "training_plans_dates_check" CHECK ("app"."training_plans"."end_date" >= "app"."training_plans"."start_date" and "app"."training_plans"."end_date" - "app"."training_plans"."start_date" < 366)
);
--> statement-breakpoint
CREATE TABLE "app"."user_settings" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"theme" text DEFAULT 'system' NOT NULL,
	"week_start" smallint DEFAULT 1 NOT NULL,
	"notification_prefs" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"health_sync" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_settings_theme_check" CHECK ("app"."user_settings"."theme" in ('system', 'light', 'dark')),
	CONSTRAINT "user_settings_week_start_check" CHECK ("app"."user_settings"."week_start" between 1 and 7)
);
--> statement-breakpoint
CREATE TABLE "app"."user_thresholds" (
	"user_id" uuid NOT NULL,
	"source" text NOT NULL,
	"valid_from" date NOT NULL,
	"hr_max" double precision,
	"hr_rest" double precision,
	"lthr" double precision,
	"threshold_speed_mps" double precision,
	"css_mps" double precision,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_thresholds_user_id_source_valid_from_pk" PRIMARY KEY("user_id","source","valid_from"),
	CONSTRAINT "user_thresholds_source_check" CHECK ("app"."user_thresholds"."source" in ('auto', 'user')),
	CONSTRAINT "user_thresholds_heart_rate_check" CHECK ("app"."user_thresholds"."hr_max" between 60 and 250 and "app"."user_thresholds"."hr_rest" between 20 and 150 and "app"."user_thresholds"."lthr" between 60 and 250),
	CONSTRAINT "user_thresholds_speed_check" CHECK ("app"."user_thresholds"."threshold_speed_mps" between 0.5 and 10 and "app"."user_thresholds"."css_mps" between 0.2 and 3)
);
--> statement-breakpoint
CREATE TABLE "app"."vo2max_estimates" (
	"activity_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"value" double precision NOT NULL,
	"method" text NOT NULL,
	"activity_version" bigint NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vo2max_estimates_method_check" CHECK ("app"."vo2max_estimates"."method" in ('acsm_hrr')),
	CONSTRAINT "vo2max_estimates_value_check" CHECK ("app"."vo2max_estimates"."value" between 10 and 100)
);
--> statement-breakpoint
CREATE TABLE "app"."vo2max_readings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"measured_at" timestamp with time zone NOT NULL,
	"time_zone" text NOT NULL,
	"value" double precision NOT NULL,
	"source" text NOT NULL,
	"external_id" text NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"change_seq" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vo2max_readings_source_check" CHECK ("app"."vo2max_readings"."source" in ('apple_health')),
	CONSTRAINT "vo2max_readings_value_check" CHECK ("app"."vo2max_readings"."value" between 10 and 100),
	CONSTRAINT "vo2max_readings_time_zone_check" CHECK (length("app"."vo2max_readings"."time_zone") between 1 and 64),
	CONSTRAINT "vo2max_readings_external_id_check" CHECK (length("app"."vo2max_readings"."external_id") between 1 and 200)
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
CREATE TABLE "app"."workout_analyses" (
	"workout_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text NOT NULL,
	"text" text,
	"prompt" text,
	"model_id" text,
	"locale" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "workout_analyses_status_check" CHECK ("app"."workout_analyses"."status" in ('pending', 'ready', 'failed')),
	CONSTRAINT "workout_analyses_ready_check" CHECK ("app"."workout_analyses"."status" <> 'ready' or "app"."workout_analyses"."text" is not null)
);
--> statement-breakpoint
CREATE TABLE "app"."workout_exercises" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"change_seq" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workout_id" uuid NOT NULL,
	"exercise_id" uuid NOT NULL,
	"sort_order" integer NOT NULL,
	"superset_group" smallint,
	"notes" text,
	CONSTRAINT "workout_exercises_id_user_id_key" UNIQUE("id","user_id"),
	CONSTRAINT "workout_exercises_sort_order_check" CHECK ("app"."workout_exercises"."sort_order" >= 0),
	CONSTRAINT "workout_exercises_superset_group_check" CHECK ("app"."workout_exercises"."superset_group" between 0 and 100),
	CONSTRAINT "workout_exercises_notes_check" CHECK (length("app"."workout_exercises"."notes") between 1 and 4000)
);
--> statement-breakpoint
CREATE TABLE "app"."workout_load" (
	"workout_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"load_value" double precision,
	"method" text,
	"intensity_factor" double precision,
	"workout_version" bigint NOT NULL,
	"local_date" date,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workout_load_method_check" CHECK ("app"."workout_load"."method" in ('hrtss', 'rtss', 'stss', 'srpe_if')),
	CONSTRAINT "workout_load_value_check" CHECK (("app"."workout_load"."load_value" is null) = ("app"."workout_load"."method" is null) and ("app"."workout_load"."load_value" is null) = ("app"."workout_load"."intensity_factor" is null)
          and "app"."workout_load"."load_value" >= 0 and "app"."workout_load"."intensity_factor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "app"."workout_load_backfill" (
	"user_id" uuid PRIMARY KEY NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."workout_sets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"change_seq" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workout_exercise_id" uuid NOT NULL,
	"sort_order" integer NOT NULL,
	"kind" text NOT NULL,
	"weight_kg" double precision,
	"reps" integer,
	"duration_s" double precision,
	"distance_m" double precision,
	"rpe" double precision,
	"rir" smallint,
	"completed_at" timestamp with time zone,
	CONSTRAINT "workout_sets_sort_order_check" CHECK ("app"."workout_sets"."sort_order" >= 0),
	CONSTRAINT "workout_sets_kind_check" CHECK ("app"."workout_sets"."kind" in ('normal', 'warmup', 'drop', 'failure')),
	CONSTRAINT "workout_sets_weight_kg_check" CHECK ("app"."workout_sets"."weight_kg" between 0 and 1000),
	CONSTRAINT "workout_sets_reps_check" CHECK ("app"."workout_sets"."reps" between 0 and 10000),
	CONSTRAINT "workout_sets_duration_s_check" CHECK ("app"."workout_sets"."duration_s" between 0 and 1e6),
	CONSTRAINT "workout_sets_distance_m_check" CHECK ("app"."workout_sets"."distance_m" between 0 and 1e6),
	CONSTRAINT "workout_sets_rpe_check" CHECK ("app"."workout_sets"."rpe" between 1 and 10),
	CONSTRAINT "workout_sets_rir_check" CHECK ("app"."workout_sets"."rir" between 0 and 20)
);
--> statement-breakpoint
CREATE TABLE "app"."workouts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"change_seq" bigint NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"routine_id" uuid,
	"title" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"time_zone" text NOT NULL,
	"notes" text,
	"source" text NOT NULL,
	"recording_mode" text NOT NULL,
	"healthkit_save_owner" text NOT NULL,
	"healthkit_status" text,
	"healthkit_workout_uuid" uuid,
	"avg_heart_rate" double precision,
	"max_heart_rate" double precision,
	"energy_kcal" double precision,
	"rpe" smallint,
	CONSTRAINT "workouts_id_user_id_key" UNIQUE("id","user_id"),
	CONSTRAINT "workouts_title_check" CHECK (length(btrim("app"."workouts"."title")) between 1 and 200 and length("app"."workouts"."title") <= 200),
	CONSTRAINT "workouts_notes_check" CHECK (length("app"."workouts"."notes") between 1 and 4000),
	CONSTRAINT "workouts_time_zone_check" CHECK (length("app"."workouts"."time_zone") between 1 and 64),
	CONSTRAINT "workouts_ended_at_check" CHECK ("app"."workouts"."ended_at" >= "app"."workouts"."started_at"),
	CONSTRAINT "workouts_source_check" CHECK ("app"."workouts"."source" in ('ios', 'watch', 'web', 'hevy')),
	CONSTRAINT "workouts_recording_mode_check" CHECK ("app"."workouts"."recording_mode" in ('watch_only', 'mirrored', 'phone_only', 'none')),
	CONSTRAINT "workouts_healthkit_save_owner_check" CHECK ("app"."workouts"."healthkit_save_owner" in ('watch', 'iphone', 'none')),
	CONSTRAINT "workouts_healthkit_status_check" CHECK ("app"."workouts"."healthkit_status" in ('recording', 'saved', 'lost')),
	CONSTRAINT "workouts_heart_rate_check" CHECK ("app"."workouts"."avg_heart_rate" between 0 and 300 and "app"."workouts"."max_heart_rate" between 0 and 300),
	CONSTRAINT "workouts_energy_kcal_check" CHECK ("app"."workouts"."energy_kcal" between 0 and 100000),
	CONSTRAINT "workouts_rpe_check" CHECK ("app"."workouts"."rpe" between 1 and 10)
);
--> statement-breakpoint
ALTER TABLE "app"."activities" ADD CONSTRAINT "activities_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."activity_analyses" ADD CONSTRAINT "activity_analyses_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."activity_analyses" ADD CONSTRAINT "activity_analyses_activity_id_user_id_activities_id_user_id_fk" FOREIGN KEY ("activity_id","user_id") REFERENCES "app"."activities"("id","user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."activity_imports" ADD CONSTRAINT "activity_imports_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."activity_load" ADD CONSTRAINT "activity_load_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."activity_load" ADD CONSTRAINT "activity_load_activity_id_user_id_activities_id_user_id_fk" FOREIGN KEY ("activity_id","user_id") REFERENCES "app"."activities"("id","user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."activity_shares" ADD CONSTRAINT "activity_shares_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."activity_shares" ADD CONSTRAINT "activity_shares_activity_id_user_id_activities_id_user_id_fk" FOREIGN KEY ("activity_id","user_id") REFERENCES "app"."activities"("id","user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."activity_streams" ADD CONSTRAINT "activity_streams_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."activity_streams" ADD CONSTRAINT "activity_streams_activity_id_user_id_activities_id_user_id_fk" FOREIGN KEY ("activity_id","user_id") REFERENCES "app"."activities"("id","user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."ai_recognitions" ADD CONSTRAINT "ai_recognitions_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."ai_usage" ADD CONSTRAINT "ai_usage_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."apple_tokens" ADD CONSTRAINT "apple_tokens_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."body_metrics" ADD CONSTRAINT "body_metrics_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."coach_changes" ADD CONSTRAINT "coach_changes_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."coach_changes" ADD CONSTRAINT "coach_changes_message_id_user_id_coach_messages_id_user_id_fk" FOREIGN KEY ("message_id","user_id") REFERENCES "app"."coach_messages"("id","user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."coach_messages" ADD CONSTRAINT "coach_messages_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."consents" ADD CONSTRAINT "consents_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."custom_foods" ADD CONSTRAINT "custom_foods_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."daily_active_energy" ADD CONSTRAINT "daily_active_energy_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."daily_training_load" ADD CONSTRAINT "daily_training_load_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."data_exports" ADD CONSTRAINT "data_exports_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."device_links" ADD CONSTRAINT "device_links_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."device_session_secrets" ADD CONSTRAINT "device_session_secrets_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "app"."devices"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."device_session_secrets" ADD CONSTRAINT "device_session_secrets_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."devices" ADD CONSTRAINT "devices_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."diary_entries" ADD CONSTRAINT "diary_entries_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."dishes" ADD CONSTRAINT "dishes_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."ended_sessions" ADD CONSTRAINT "ended_sessions_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."entitlements" ADD CONSTRAINT "entitlements_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."exercise_translations" ADD CONSTRAINT "exercise_translations_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "app"."exercises"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."exercises" ADD CONSTRAINT "exercises_owner_user_id_profiles_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."favourite_foods" ADD CONSTRAINT "favourite_foods_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."health_data_purges" ADD CONSTRAINT "health_data_purges_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."hevy_connections" ADD CONSTRAINT "hevy_connections_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."hevy_exercises" ADD CONSTRAINT "hevy_exercises_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."hevy_routines" ADD CONSTRAINT "hevy_routines_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."hevy_workouts" ADD CONSTRAINT "hevy_workouts_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."medication_periods" ADD CONSTRAINT "medication_periods_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."nutrition_goals" ADD CONSTRAINT "nutrition_goals_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."overall_analyses" ADD CONSTRAINT "overall_analyses_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."planned_sessions" ADD CONSTRAINT "planned_sessions_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."planned_sessions" ADD CONSTRAINT "planned_sessions_plan_id_user_id_training_plans_id_user_id_fk" FOREIGN KEY ("plan_id","user_id") REFERENCES "app"."training_plans"("id","user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."privacy_zones" ADD CONSTRAINT "privacy_zones_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."recipes" ADD CONSTRAINT "recipes_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."routine_folders" ADD CONSTRAINT "routine_folders_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."routines" ADD CONSTRAINT "routines_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."sync_mutations" ADD CONSTRAINT "sync_mutations_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."sync_mutations" ADD CONSTRAINT "sync_mutations_entity_sync_entities_name_fk" FOREIGN KEY ("entity") REFERENCES "app"."sync_entities"("name") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."sync_state" ADD CONSTRAINT "sync_state_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."training_load_recompute" ADD CONSTRAINT "training_load_recompute_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."training_plans" ADD CONSTRAINT "training_plans_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."user_settings" ADD CONSTRAINT "user_settings_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."user_thresholds" ADD CONSTRAINT "user_thresholds_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."vo2max_estimates" ADD CONSTRAINT "vo2max_estimates_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."vo2max_estimates" ADD CONSTRAINT "vo2max_estimates_activity_id_user_id_activities_id_user_id_fk" FOREIGN KEY ("activity_id","user_id") REFERENCES "app"."activities"("id","user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."vo2max_readings" ADD CONSTRAINT "vo2max_readings_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."water_entries" ADD CONSTRAINT "water_entries_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."workout_analyses" ADD CONSTRAINT "workout_analyses_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."workout_analyses" ADD CONSTRAINT "workout_analyses_workout_id_user_id_workouts_id_user_id_fk" FOREIGN KEY ("workout_id","user_id") REFERENCES "app"."workouts"("id","user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."workout_exercises" ADD CONSTRAINT "workout_exercises_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."workout_exercises" ADD CONSTRAINT "workout_exercises_workout_id_user_id_workouts_id_user_id_fk" FOREIGN KEY ("workout_id","user_id") REFERENCES "app"."workouts"("id","user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."workout_load" ADD CONSTRAINT "workout_load_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."workout_load" ADD CONSTRAINT "workout_load_workout_id_user_id_workouts_id_user_id_fk" FOREIGN KEY ("workout_id","user_id") REFERENCES "app"."workouts"("id","user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."workout_load_backfill" ADD CONSTRAINT "workout_load_backfill_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."workout_sets" ADD CONSTRAINT "workout_sets_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."workout_sets" ADD CONSTRAINT "workout_sets_workout_exercise_id_user_id_workout_exercises_id_user_id_fk" FOREIGN KEY ("workout_exercise_id","user_id") REFERENCES "app"."workout_exercises"("id","user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "app"."workouts" ADD CONSTRAINT "workouts_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "account_deletions_pending_idx" ON "app"."account_deletions" USING btree ("requested_at") WHERE "app"."account_deletions"."completed_at" is null;
--> statement-breakpoint
CREATE INDEX "activities_feed_idx" ON "app"."activities" USING btree ("user_id","change_seq","id");
--> statement-breakpoint
CREATE INDEX "activities_purge_idx" ON "app"."activities" USING btree ("deleted_at") WHERE "app"."activities"."deleted_at" is not null;
--> statement-breakpoint
CREATE INDEX "activities_list_idx" ON "app"."activities" USING btree ("user_id","started_at" DESC NULLS LAST,"id" DESC NULLS LAST);
--> statement-breakpoint
CREATE UNIQUE INDEX "activities_external_id_key" ON "app"."activities" USING btree ("user_id","source","external_id") WHERE "app"."activities"."external_id" is not null;
--> statement-breakpoint
CREATE INDEX "activity_analyses_pending_idx" ON "app"."activity_analyses" USING btree ("requested_at") WHERE "app"."activity_analyses"."status" = 'pending';
--> statement-breakpoint
CREATE INDEX "activity_imports_user_id_idx" ON "app"."activity_imports" USING btree ("user_id","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "activity_shares_token_key" ON "app"."activity_shares" USING btree ("token");
--> statement-breakpoint
CREATE INDEX "activity_shares_user_id_idx" ON "app"."activity_shares" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX "ai_recognitions_user_idx" ON "app"."ai_recognitions" USING btree ("user_id","created_at");
--> statement-breakpoint
CREATE INDEX "ai_recognitions_pending_idx" ON "app"."ai_recognitions" USING btree ("requested_at") WHERE "app"."ai_recognitions"."status" = 'pending';
--> statement-breakpoint
CREATE INDEX "ai_usage_quota_idx" ON "app"."ai_usage" USING btree ("user_id","created_at");
--> statement-breakpoint
CREATE INDEX "body_metrics_feed_idx" ON "app"."body_metrics" USING btree ("user_id","change_seq","id");
--> statement-breakpoint
CREATE INDEX "body_metrics_purge_idx" ON "app"."body_metrics" USING btree ("deleted_at") WHERE "app"."body_metrics"."deleted_at" is not null;
--> statement-breakpoint
CREATE INDEX "body_metrics_trend_idx" ON "app"."body_metrics" USING btree ("user_id","kind","measured_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "body_metrics_external_id_key" ON "app"."body_metrics" USING btree ("user_id","source",lower("external_id"));
--> statement-breakpoint
CREATE INDEX "coach_changes_message_idx" ON "app"."coach_changes" USING btree ("message_id");
--> statement-breakpoint
CREATE INDEX "coach_messages_user_idx" ON "app"."coach_messages" USING btree ("user_id","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "consents_active_purpose_key" ON "app"."consents" USING btree ("user_id","purpose") WHERE "app"."consents"."revoked_at" is null;
--> statement-breakpoint
CREATE INDEX "custom_foods_feed_idx" ON "app"."custom_foods" USING btree ("user_id","change_seq","id");
--> statement-breakpoint
CREATE INDEX "custom_foods_purge_idx" ON "app"."custom_foods" USING btree ("deleted_at") WHERE "app"."custom_foods"."deleted_at" is not null;
--> statement-breakpoint
CREATE INDEX "data_exports_user_id_idx" ON "app"."data_exports" USING btree ("user_id","requested_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "data_exports_one_pending_key" ON "app"."data_exports" USING btree ("user_id") WHERE "app"."data_exports"."status" = 'pending';
--> statement-breakpoint
CREATE INDEX "device_links_user_id_idx" ON "app"."device_links" USING btree ("user_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "device_links_code_hash_key" ON "app"."device_links" USING btree ("code_hash");
--> statement-breakpoint
CREATE INDEX "device_links_expires_at_idx" ON "app"."device_links" USING btree ("expires_at");
--> statement-breakpoint
CREATE INDEX "device_session_secrets_user_id_idx" ON "app"."device_session_secrets" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX "device_session_secrets_end_requested_idx" ON "app"."device_session_secrets" USING btree ("end_requested_at") WHERE "app"."device_session_secrets"."end_requested_at" is not null;
--> statement-breakpoint
CREATE INDEX "devices_user_id_idx" ON "app"."devices" USING btree ("user_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "devices_auth_session_id_key" ON "app"."devices" USING btree ("auth_session_id");
--> statement-breakpoint
CREATE INDEX "diary_entries_feed_idx" ON "app"."diary_entries" USING btree ("user_id","change_seq","id");
--> statement-breakpoint
CREATE INDEX "diary_entries_purge_idx" ON "app"."diary_entries" USING btree ("deleted_at") WHERE "app"."diary_entries"."deleted_at" is not null;
--> statement-breakpoint
CREATE INDEX "diary_entries_date_idx" ON "app"."diary_entries" USING btree ("user_id","date");
--> statement-breakpoint
CREATE INDEX "diary_entries_dish_idx" ON "app"."diary_entries" USING btree ("user_id","dish_id") WHERE "app"."diary_entries"."dish_id" is not null;
--> statement-breakpoint
CREATE INDEX "dishes_feed_idx" ON "app"."dishes" USING btree ("user_id","change_seq","id");
--> statement-breakpoint
CREATE INDEX "dishes_purge_idx" ON "app"."dishes" USING btree ("deleted_at") WHERE "app"."dishes"."deleted_at" is not null;
--> statement-breakpoint
CREATE INDEX "dishes_cooked_on_idx" ON "app"."dishes" USING btree ("user_id","cooked_on");
--> statement-breakpoint
CREATE INDEX "ended_sessions_user_id_idx" ON "app"."ended_sessions" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX "entitlements_user_id_idx" ON "app"."entitlements" USING btree ("user_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "entitlements_source_external_id_key" ON "app"."entitlements" USING btree ("source","external_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "exercises_slug_key" ON "app"."exercises" USING btree ("slug") WHERE "app"."exercises"."owner_user_id" is null;
--> statement-breakpoint
CREATE INDEX "exercises_owner_user_id_idx" ON "app"."exercises" USING btree ("owner_user_id");
--> statement-breakpoint
CREATE INDEX "favourite_foods_feed_idx" ON "app"."favourite_foods" USING btree ("user_id","change_seq","id");
--> statement-breakpoint
CREATE INDEX "favourite_foods_purge_idx" ON "app"."favourite_foods" USING btree ("deleted_at") WHERE "app"."favourite_foods"."deleted_at" is not null;
--> statement-breakpoint
CREATE UNIQUE INDEX "favourite_foods_food_key" ON "app"."favourite_foods" USING btree ("user_id","food_source","food_ref") WHERE "app"."favourite_foods"."deleted_at" is null;
--> statement-breakpoint
CREATE INDEX "health_data_purges_pending_idx" ON "app"."health_data_purges" USING btree ("user_id") WHERE "app"."health_data_purges"."objects_removed_at" is null;
--> statement-breakpoint
CREATE UNIQUE INDEX "hevy_connections_webhook_id_key" ON "app"."hevy_connections" USING btree ("webhook_id");
--> statement-breakpoint
CREATE INDEX "medication_periods_user_id_idx" ON "app"."medication_periods" USING btree ("user_id","start_date");
--> statement-breakpoint
CREATE INDEX "overall_analyses_user_idx" ON "app"."overall_analyses" USING btree ("user_id","requested_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "overall_analyses_one_pending_key" ON "app"."overall_analyses" USING btree ("user_id") WHERE "app"."overall_analyses"."status" = 'pending';
--> statement-breakpoint
CREATE INDEX "overall_analyses_pending_idx" ON "app"."overall_analyses" USING btree ("requested_at") WHERE "app"."overall_analyses"."status" = 'pending';
--> statement-breakpoint
CREATE INDEX "planned_sessions_user_date_idx" ON "app"."planned_sessions" USING btree ("user_id","date");
--> statement-breakpoint
CREATE INDEX "planned_sessions_plan_id_idx" ON "app"."planned_sessions" USING btree ("plan_id","date");
--> statement-breakpoint
CREATE UNIQUE INDEX "planned_sessions_completed_activity_key" ON "app"."planned_sessions" USING btree ("completed_activity_id") WHERE "app"."planned_sessions"."completed_activity_id" is not null;
--> statement-breakpoint
CREATE UNIQUE INDEX "planned_sessions_completed_workout_key" ON "app"."planned_sessions" USING btree ("completed_workout_id") WHERE "app"."planned_sessions"."completed_workout_id" is not null;
--> statement-breakpoint
CREATE INDEX "privacy_zones_user_id_idx" ON "app"."privacy_zones" USING btree ("user_id","created_at");
--> statement-breakpoint
CREATE INDEX "recipes_feed_idx" ON "app"."recipes" USING btree ("user_id","change_seq","id");
--> statement-breakpoint
CREATE INDEX "recipes_purge_idx" ON "app"."recipes" USING btree ("deleted_at") WHERE "app"."recipes"."deleted_at" is not null;
--> statement-breakpoint
CREATE INDEX "routine_folders_feed_idx" ON "app"."routine_folders" USING btree ("user_id","change_seq","id");
--> statement-breakpoint
CREATE INDEX "routine_folders_purge_idx" ON "app"."routine_folders" USING btree ("deleted_at") WHERE "app"."routine_folders"."deleted_at" is not null;
--> statement-breakpoint
CREATE INDEX "routines_feed_idx" ON "app"."routines" USING btree ("user_id","change_seq","id");
--> statement-breakpoint
CREATE INDEX "routines_purge_idx" ON "app"."routines" USING btree ("deleted_at") WHERE "app"."routines"."deleted_at" is not null;
--> statement-breakpoint
CREATE INDEX "sync_mutations_applied_at_idx" ON "app"."sync_mutations" USING btree ("applied_at");
--> statement-breakpoint
CREATE INDEX "training_plans_user_id_idx" ON "app"."training_plans" USING btree ("user_id","start_date");
--> statement-breakpoint
CREATE INDEX "vo2max_readings_feed_idx" ON "app"."vo2max_readings" USING btree ("user_id","change_seq","id");
--> statement-breakpoint
CREATE INDEX "vo2max_readings_purge_idx" ON "app"."vo2max_readings" USING btree ("deleted_at") WHERE "app"."vo2max_readings"."deleted_at" is not null;
--> statement-breakpoint
CREATE INDEX "vo2max_readings_trend_idx" ON "app"."vo2max_readings" USING btree ("user_id","measured_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "vo2max_readings_external_id_key" ON "app"."vo2max_readings" USING btree ("user_id","source","external_id");
--> statement-breakpoint
CREATE INDEX "water_entries_feed_idx" ON "app"."water_entries" USING btree ("user_id","change_seq","id");
--> statement-breakpoint
CREATE INDEX "water_entries_purge_idx" ON "app"."water_entries" USING btree ("deleted_at") WHERE "app"."water_entries"."deleted_at" is not null;
--> statement-breakpoint
CREATE INDEX "water_entries_date_idx" ON "app"."water_entries" USING btree ("user_id","date");
--> statement-breakpoint
CREATE INDEX "workout_analyses_pending_idx" ON "app"."workout_analyses" USING btree ("requested_at") WHERE "app"."workout_analyses"."status" = 'pending';
--> statement-breakpoint
CREATE INDEX "workout_exercises_feed_idx" ON "app"."workout_exercises" USING btree ("user_id","change_seq","id");
--> statement-breakpoint
CREATE INDEX "workout_exercises_purge_idx" ON "app"."workout_exercises" USING btree ("deleted_at") WHERE "app"."workout_exercises"."deleted_at" is not null;
--> statement-breakpoint
CREATE INDEX "workout_exercises_workout_id_idx" ON "app"."workout_exercises" USING btree ("workout_id");
--> statement-breakpoint
CREATE INDEX "workout_exercises_exercise_id_idx" ON "app"."workout_exercises" USING btree ("user_id","exercise_id");
--> statement-breakpoint
CREATE INDEX "workout_sets_feed_idx" ON "app"."workout_sets" USING btree ("user_id","change_seq","id");
--> statement-breakpoint
CREATE INDEX "workout_sets_purge_idx" ON "app"."workout_sets" USING btree ("deleted_at") WHERE "app"."workout_sets"."deleted_at" is not null;
--> statement-breakpoint
CREATE INDEX "workout_sets_workout_exercise_id_idx" ON "app"."workout_sets" USING btree ("workout_exercise_id");
--> statement-breakpoint
CREATE INDEX "workouts_feed_idx" ON "app"."workouts" USING btree ("user_id","change_seq","id");
--> statement-breakpoint
CREATE INDEX "workouts_purge_idx" ON "app"."workouts" USING btree ("deleted_at") WHERE "app"."workouts"."deleted_at" is not null;
--> statement-breakpoint
CREATE INDEX "workouts_started_at_idx" ON "app"."workouts" USING btree ("user_id","started_at");
