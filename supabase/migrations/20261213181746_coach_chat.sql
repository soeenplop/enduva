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
ALTER TABLE "app"."coach_changes" ADD CONSTRAINT "coach_changes_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."coach_changes" ADD CONSTRAINT "coach_changes_message_id_user_id_coach_messages_id_user_id_fk" FOREIGN KEY ("message_id","user_id") REFERENCES "app"."coach_messages"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."coach_messages" ADD CONSTRAINT "coach_messages_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "coach_changes_message_idx" ON "app"."coach_changes" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "coach_messages_user_idx" ON "app"."coach_messages" USING btree ("user_id","created_at");