CREATE TABLE "app"."sync_mutations" (
	"user_id" uuid NOT NULL,
	"mutation_id" uuid NOT NULL,
	"entity" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"op" text NOT NULL,
	"base_version" bigint,
	"status" text NOT NULL,
	"result_version" bigint,
	"reason" text,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sync_mutations_user_id_mutation_id_pk" PRIMARY KEY("user_id","mutation_id"),
	CONSTRAINT "sync_mutations_op_check" CHECK ("app"."sync_mutations"."op" in ('upsert', 'delete')),
	CONSTRAINT "sync_mutations_status_check" CHECK ("app"."sync_mutations"."status" in ('applied', 'conflict', 'gone', 'rejected')),
	CONSTRAINT "sync_mutations_reason_check" CHECK (("app"."sync_mutations"."status" = 'rejected') = ("app"."sync_mutations"."reason" is not null))
);
--> statement-breakpoint
CREATE TABLE "app"."sync_state" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"last_seq" bigint DEFAULT 0 NOT NULL,
	"purged_seq" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "sync_state_seq_check" CHECK ("app"."sync_state"."purged_seq" >= 0 and "app"."sync_state"."purged_seq" <= "app"."sync_state"."last_seq")
);
--> statement-breakpoint
ALTER TABLE "app"."sync_mutations" ADD CONSTRAINT "sync_mutations_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."sync_state" ADD CONSTRAINT "sync_state_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sync_mutations_applied_at_idx" ON "app"."sync_mutations" USING btree ("applied_at");