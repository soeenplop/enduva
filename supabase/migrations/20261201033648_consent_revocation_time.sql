-- Revocation time from the privacy event log (task G1.3, ADR-0007). Hand-written.
--
-- After a restore, the privacy-log replay re-applies a consent withdrawal that the restored database doesn't have.
-- Stamped at replay time, the withdrawal would restart the 30-day grace period after which withdrawn health data is
-- purged (02-architecture → health-data consent). So a transaction may name the logged time in the
-- transaction-local setting `app.revoked_at`, and the revocation is stamped with it instead of the clock.
--
-- Same function as in 20261127065600_account_security.sql otherwise: revocation stays one-way, and the time stays
-- between the row's start (`granted_at`/`created_at`) and the moment of the UPDATE. A named time can only move a
-- revocation earlier (never later than the clock), which ends consent sooner, never later; one before the row's start
-- (a restored row granted after the logged withdrawal, e.g. clocks of two servers) becomes that start. Without the
-- setting, nothing changes.
--
-- Likewise a grant may name its logged time in `app.granted_at`, never later than now: when the backup holds an older
-- withdrawal and the user granted again and withdrew after the backup, the replay restores that later period as a row
-- of its own, so the latest withdrawal on record is the one that began the current withdrawn state.

set role enduva_owner;

create or replace function app.keep_revocation() returns trigger
  language plpgsql
  set search_path = ''
  as $$
declare
  named timestamptz := nullif(pg_catalog.current_setting('app.revoked_at', true), '')::timestamptz;
begin
  if old.revoked_at is not null then
    if new.revoked_at is distinct from old.revoked_at then
      raise exception 'A revoked row in %.% stays revoked', tg_table_schema, tg_table_name
        using errcode = 'check_violation', hint = 'Insert a new row instead.';
    end if;
  elsif new.revoked_at is not null then
    new.revoked_at := greatest(
      least(coalesce(named, clock_timestamp()), clock_timestamp()),
      (to_jsonb(old) ->> tg_argv[0])::timestamptz
    );
  end if;
  return new;
end
$$;

create function app.consent_grant_time() returns trigger
  language plpgsql
  set search_path = ''
  as $$
declare
  named timestamptz := nullif(pg_catalog.current_setting('app.granted_at', true), '')::timestamptz;
begin
  if named is not null then
    new.granted_at := least(named, clock_timestamp());
  end if;
  return new;
end
$$;

revoke all on function app.consent_grant_time() from public;

reset role;

create trigger consent_grant_time before insert on app.consents for each row execute function app.consent_grant_time();
