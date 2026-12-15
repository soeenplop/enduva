-- The privacy event log (task G1.3, ADR-0007, ADR-0010 → Privacy log): schema `privacy_log`, owned by privacy_log_owner.
-- Table by drizzle-kit, the rest hand-written.
--
-- Append-only: an event is written in the transaction of the change it records, and nobody, the owner included, changes
-- or removes one. The runtime roles read events and insert the writer's columns only: `seq` and `recorded_at`, which the
-- replay trusts for order and time, are always the database's. No row-level security: the replay and nothing else reads
-- across users, and the log holds no health data.

set role privacy_log_owner;

CREATE TABLE "privacy_log"."events" (
	"seq" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "privacy_log"."events_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"id" uuid NOT NULL,
	"type" text NOT NULL,
	"user_id" uuid NOT NULL,
	"payload" jsonb DEFAULT '{}' NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "events_id_key" UNIQUE("id"),
	CONSTRAINT "events_type_check" CHECK ("privacy_log"."events"."type" in ('account_deletion', 'consent_change', 'health_data_purge'))
);
--> statement-breakpoint
CREATE INDEX "events_user_idx" ON "privacy_log"."events" USING btree ("user_id","seq");
--> statement-breakpoint
CREATE INDEX "events_type_idx" ON "privacy_log"."events" USING btree ("type","user_id");

create function privacy_log.reject_change() returns trigger
  language plpgsql
  set search_path = pg_catalog, pg_temp
  as $$
begin
  raise exception 'privacy_log.events is append-only' using errcode = 'insufficient_privilege';
end
$$;

revoke all on function privacy_log.reject_change() from public;

create trigger no_update_or_delete before update or delete on privacy_log.events
  for each row execute function privacy_log.reject_change();
create trigger no_truncate before truncate on privacy_log.events
  for each statement execute function privacy_log.reject_change();

grant select, insert (id, type, user_id, payload) on privacy_log.events to enduva_api, enduva_worker;
