CREATE TABLE "app"."privacy_log_binding" (
	"singleton" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"log_instance" uuid NOT NULL,
	"bound_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "privacy_log_binding_singleton_check" CHECK ("app"."privacy_log_binding"."singleton")
);
