CREATE TABLE "app"."admin_audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" uuid NOT NULL,
	"action" text NOT NULL,
	"target_user_id" uuid,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_audit_log_action_check" CHECK ("app"."admin_audit_log"."action" in ('ai_quota_set', 'ai_quota_cleared', 'entitlement_set', 'feature_flag_set')),
	CONSTRAINT "admin_audit_log_details_check" CHECK (jsonb_typeof("app"."admin_audit_log"."details") = 'object')
);
--> statement-breakpoint
CREATE TABLE "app"."ai_quota_overrides" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"daily_quota" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid NOT NULL,
	CONSTRAINT "ai_quota_overrides_quota_check" CHECK ("app"."ai_quota_overrides"."daily_quota" between 0 and 10000)
);
--> statement-breakpoint
CREATE TABLE "app"."feature_flags" (
	"key" text PRIMARY KEY NOT NULL,
	"enabled" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "feature_flags_key_check" CHECK ("app"."feature_flags"."key" in ('ai_kill_switch'))
);
--> statement-breakpoint
ALTER TABLE "app"."admin_audit_log" ADD CONSTRAINT "admin_audit_log_target_user_id_profiles_user_id_fk" FOREIGN KEY ("target_user_id") REFERENCES "app"."profiles"("user_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."ai_quota_overrides" ADD CONSTRAINT "ai_quota_overrides_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_audit_log_created_idx" ON "app"."admin_audit_log" USING btree ("created_at");
-- Admin area (task 5.3, ADR-0012): who is an admin, the global feature flags (AI kill switch), per-user AI quota
-- overrides, manual entitlements and the audit log of admin actions.
--
-- An admin is a profile with `role = 'admin'`; only an operator sets it (ADR-0002: `role` is in no grant). The API
-- checks it on every admin endpoint, and every admin function checks it again in the database (app.is_admin()), so a
-- bug in the API can't open the admin functions to other users. The functions act across users and are owned by
-- enduva_definer; each writes its audit entry in the same transaction as its change.

-- Who is an admin -------------------------------------------------------------------------------------------------

-- Whether the transaction's user is an admin. An invoker function: as enduva_api it sees only the user's own profile
-- (own_rows), and inside the admin functions it reads that same row.
create function app.is_admin() returns pg_catalog.bool
  language sql
  stable
  set search_path = pg_catalog, pg_temp
  as $$
    select exists (select from app.profiles p
                   where p.user_id operator(pg_catalog.=) app.current_user_id()
                     and p.role operator(pg_catalog.=) 'admin')
  $$;

revoke all on function app.is_admin() from public;
grant execute on function app.is_admin() to enduva_api, enduva_definer;

-- Ownership and RLS -----------------------------------------------------------------------------------------------

alter table app.feature_flags enable row level security;
alter table app.feature_flags force row level security;
alter table app.ai_quota_overrides enable row level security;
alter table app.ai_quota_overrides force row level security;
alter table app.admin_audit_log enable row level security;
alter table app.admin_audit_log force row level security;

-- Flags are global, not a user's row: the egress gate reads them in every AI transaction, the API's and the worker's.
create policy read_flags on app.feature_flags for select to enduva_api, enduva_worker
  using (true);

-- A user's quota check reads their own override, in requests and in worker jobs.
create policy own_rows on app.ai_quota_overrides for select to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()));

-- Only admins read the audit log; nobody but the admin functions writes it, and nobody changes or deletes an entry.
create policy admin_read on app.admin_audit_log for select to enduva_api
  using ((select app.is_admin()));

-- Grants ----------------------------------------------------------------------------------------------------------

grant select on app.feature_flags to enduva_api, enduva_worker;
grant select on app.ai_quota_overrides to enduva_api, enduva_worker;
grant select on app.admin_audit_log to enduva_api;

-- What the admin functions below read and write across users. `profiles`, `consents`, `devices`,
-- `account_deletions` and `account_suspensions` are readable by the definer already (baseline_account).
grant select on app.ai_usage, app.entitlements to enduva_definer;
grant insert (user_id, tier, source, valid_until), update (tier, valid_from, valid_until)
  on app.entitlements to enduva_definer;
grant select, insert (user_id, daily_quota, updated_by), update (daily_quota, updated_at, updated_by), delete
  on app.ai_quota_overrides to enduva_definer;
grant select, insert (key, enabled, updated_by), update (enabled, updated_at, updated_by)
  on app.feature_flags to enduva_definer;
grant insert (actor_id, action, target_user_id, details) on app.admin_audit_log to enduva_definer;

set role enduva_definer;

-- The users for the admin list, newest first, optionally those whose ID starts with `p_query` (a full ID finds one).
-- Only what operations need (ADR-0012 → Data minimisation): no health data, no profile fields beyond role and
-- language, no email (that is at Auth). `consents`: the active purposes. `ai_calls_24h` counts what the quota counts
-- from the usage ledger; `ai_calls_30d` and the tokens are the last 30 days. `tier` is the best active entitlement,
-- `free` without one; `manual_*` is the admin-set entitlement, if any. `total` is the number of matching users.
create function app.admin_users(p_query pg_catalog.text, p_limit pg_catalog.int4, p_offset pg_catalog.int4)
  returns table (
    user_id pg_catalog.uuid,
    created_at pg_catalog.timestamptz,
    last_active_at pg_catalog.timestamptz,
    role pg_catalog.text,
    locale pg_catalog.text,
    deletion_requested pg_catalog.bool,
    suspended pg_catalog.bool,
    consents pg_catalog.text[],
    ai_calls_24h pg_catalog.int4,
    ai_calls_30d pg_catalog.int4,
    ai_tokens_30d pg_catalog.int8,
    ai_quota_override pg_catalog.int4,
    tier pg_catalog.text,
    manual_tier pg_catalog.text,
    manual_valid_until pg_catalog.timestamptz,
    total pg_catalog.int8
  )
  language plpgsql
  stable
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  return query
    select p.user_id, p.created_at,
           greatest(p.updated_at, d.last_seen_at, u.last_call_at),
           p.role, p.locale,
           exists (select from app.account_deletions x where x.user_id operator(pg_catalog.=) p.user_id),
           exists (select from app.account_suspensions s where s.user_id operator(pg_catalog.=) p.user_id),
           array(select k.purpose from app.consents k
                 where k.user_id operator(pg_catalog.=) p.user_id and k.revoked_at is null order by k.purpose),
           coalesce(u.calls_24h, 0)::pg_catalog.int4, coalesce(u.calls_30d, 0)::pg_catalog.int4,
           coalesce(u.tokens_30d, 0)::pg_catalog.int8,
           o.daily_quota,
           coalesce((select e.tier from app.entitlements e
                     where e.user_id operator(pg_catalog.=) p.user_id
                       and e.valid_from operator(pg_catalog.<=) pg_catalog.now()
                       and (e.valid_until is null or e.valid_until operator(pg_catalog.>) pg_catalog.now())
                     order by e.tier operator(pg_catalog.=) 'premium' desc limit 1), 'free'),
           m.tier, m.valid_until,
           pg_catalog.count(*) over ()
    from app.profiles p
    left join lateral (select pg_catalog.max(v.last_seen_at) as last_seen_at from app.devices v
                       where v.user_id operator(pg_catalog.=) p.user_id) d on true
    left join lateral (
      select pg_catalog.max(a.created_at) as last_call_at,
             pg_catalog.count(*) filter (where a.created_at operator(pg_catalog.>)
               (pg_catalog.now() operator(pg_catalog.-) '24 hours'::pg_catalog.interval)) as calls_24h,
             pg_catalog.count(*) as calls_30d,
             pg_catalog.sum(a.input_tokens operator(pg_catalog.+) a.output_tokens) as tokens_30d
      from app.ai_usage a
      where a.user_id operator(pg_catalog.=) p.user_id
        and a.created_at operator(pg_catalog.>) (pg_catalog.now() operator(pg_catalog.-) '30 days'::pg_catalog.interval)
    ) u on true
    left join app.ai_quota_overrides o on o.user_id operator(pg_catalog.=) p.user_id
    left join lateral (select e.tier, e.valid_until from app.entitlements e
                       where e.user_id operator(pg_catalog.=) p.user_id and e.source operator(pg_catalog.=) 'manual'
                       order by e.created_at desc limit 1) m on true
    where p_query is null
       or pg_catalog.starts_with(p.user_id::pg_catalog.text, pg_catalog.lower(p_query))
    order by p.created_at desc, p.user_id
    limit p_limit offset p_offset;
end
$$;

revoke all on function app.admin_users(pg_catalog.text, pg_catalog.int4, pg_catalog.int4) from public;
grant execute on function app.admin_users(pg_catalog.text, pg_catalog.int4, pg_catalog.int4) to enduva_api;

-- Sets a user's daily AI quota (`p_daily_quota`), or goes back to the default (null). Raises `P0002` for an unknown
-- user. Audited with the previous value.
create function app.admin_set_ai_quota(p_user pg_catalog.uuid, p_daily_quota pg_catalog.int4)
  returns void
  language plpgsql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
declare
  previous pg_catalog.int4;
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  perform from app.profiles p where p.user_id operator(pg_catalog.=) p_user;
  if not found then
    raise exception 'no such user' using errcode = 'P0002';
  end if;
  select o.daily_quota into previous from app.ai_quota_overrides o
    where o.user_id operator(pg_catalog.=) p_user for update;
  if p_daily_quota is null then
    delete from app.ai_quota_overrides o where o.user_id operator(pg_catalog.=) p_user;
  else
    insert into app.ai_quota_overrides as o (user_id, daily_quota, updated_by)
      values (p_user, p_daily_quota, app.current_user_id())
      on conflict (user_id) do update
        set daily_quota = excluded.daily_quota, updated_by = excluded.updated_by, updated_at = pg_catalog.now();
  end if;
  insert into app.admin_audit_log (actor_id, action, target_user_id, details)
    values (app.current_user_id(), case when p_daily_quota is null then 'ai_quota_cleared' else 'ai_quota_set' end,
            p_user, pg_catalog.jsonb_build_object('dailyQuota', p_daily_quota, 'previous', previous));
end
$$;

revoke all on function app.admin_set_ai_quota(pg_catalog.uuid, pg_catalog.int4) from public;
grant execute on function app.admin_set_ai_quota(pg_catalog.uuid, pg_catalog.int4) to enduva_api;

-- Sets a user's manual entitlement (source `manual`): `p_tier` from now until `p_valid_until` (null: open-ended).
-- Store entitlements (App Store, web) are left alone; the best active one wins. Raises `P0002` for an unknown user.
-- Audited with the previous manual entitlement.
create function app.admin_set_entitlement(
  p_user pg_catalog.uuid, p_tier pg_catalog.text, p_valid_until pg_catalog.timestamptz
)
  returns void
  language plpgsql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
declare
  previous pg_catalog.jsonb;
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  perform from app.profiles p where p.user_id operator(pg_catalog.=) p_user;
  if not found then
    raise exception 'no such user' using errcode = 'P0002';
  end if;
  select pg_catalog.jsonb_build_object('tier', e.tier, 'validUntil', e.valid_until) into previous
    from app.entitlements e
    where e.user_id operator(pg_catalog.=) p_user and e.source operator(pg_catalog.=) 'manual'
    order by e.created_at desc limit 1;
  update app.entitlements e
    set tier = p_tier, valid_from = pg_catalog.now(), valid_until = p_valid_until
    where e.user_id operator(pg_catalog.=) p_user and e.source operator(pg_catalog.=) 'manual';
  if not found then
    insert into app.entitlements (user_id, tier, source, valid_until) values (p_user, p_tier, 'manual', p_valid_until);
  end if;
  insert into app.admin_audit_log (actor_id, action, target_user_id, details)
    values (app.current_user_id(), 'entitlement_set', p_user,
            pg_catalog.jsonb_build_object('tier', p_tier, 'validUntil', p_valid_until, 'previous', previous));
end
$$;

revoke all on function app.admin_set_entitlement(pg_catalog.uuid, pg_catalog.text, pg_catalog.timestamptz) from public;
grant execute on function app.admin_set_entitlement(pg_catalog.uuid, pg_catalog.text, pg_catalog.timestamptz)
  to enduva_api;

-- Switches a feature flag. Takes effect with the commit: the egress gate reads the flag in each AI transaction.
create function app.admin_set_feature_flag(p_key pg_catalog.text, p_enabled pg_catalog.bool)
  returns void
  language plpgsql
  volatile
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  insert into app.feature_flags as f (key, enabled, updated_by) values (p_key, p_enabled, app.current_user_id())
    on conflict (key) do update
      set enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = pg_catalog.now();
  insert into app.admin_audit_log (actor_id, action, details)
    values (app.current_user_id(), 'feature_flag_set',
            pg_catalog.jsonb_build_object('key', p_key, 'enabled', p_enabled));
end
$$;

revoke all on function app.admin_set_feature_flag(pg_catalog.text, pg_catalog.bool) from public;
grant execute on function app.admin_set_feature_flag(pg_catalog.text, pg_catalog.bool) to enduva_api;

set role enduva_owner;
