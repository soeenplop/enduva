-- Public share links and privacy zones (task 1.10a): ownership, RLS, grants, triggers and the narrow
-- SECURITY DEFINER lookup function for unauthenticated public share reads. Hand-written.

-- app.privacy_zones: user-owned sensitive locations redacted from shared routes ------------------------------------

alter table app.privacy_zones owner to enduva_owner;
alter table app.privacy_zones enable row level security;
alter table app.privacy_zones force row level security;
create policy own_rows on app.privacy_zones for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

create trigger set_updated_at before update on app.privacy_zones
  for each row execute function app.set_updated_at();

grant select,
  insert (user_id, label, center_lat, center_lng, radius_m),
  update (label, center_lat, center_lng, radius_m),
  delete
  on app.privacy_zones to enduva_api;
grant select on app.privacy_zones to enduva_worker;

-- app.activity_shares: explicit per-activity public share links ----------------------------------------------------

alter table app.activity_shares owner to enduva_owner;
alter table app.activity_shares enable row level security;
alter table app.activity_shares force row level security;
create policy own_rows on app.activity_shares for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

create trigger set_updated_at before update on app.activity_shares
  for each row execute function app.set_updated_at();

-- Token is immutable once created: revoking deletes the row and re-sharing inserts a new token.
grant select,
  insert (activity_id, user_id, token, include_route, include_heart_rate),
  update (include_route, include_heart_rate),
  delete
  on app.activity_shares to enduva_api;
grant select on app.activity_shares to enduva_worker;

-- Public share lookup ----------------------------------------------------------------------------------------------
--
-- Owned by the migration role (postgres, SECURITY DEFINER), like app.auth_session_active(), because it must verify
-- that the owner's Supabase Auth account is active (`auth.users`) and read the matched share across RLS without
-- widening any table policy for enduva_api. Enforces the allowlist and privacy gates inside SQL as defense in depth:
-- returns NULL unless the share exists, the activity is live, the account is active (not deleted or banned, no row in
-- app.account_deletions), and the owner currently holds an active `health_data` consent.

create function app.public_activity_share(p_token pg_catalog.text) returns pg_catalog.jsonb
  language sql
  stable
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select pg_catalog.jsonb_build_object(
      'includeRoute', sh.include_route,
      'includeHeartRate', sh.include_heart_rate,
      'sport', a.sport,
      'startedAt', a.started_at,
      'timeZone', a.time_zone,
      'durationS', a.duration_s,
      'movingTimeS', a.moving_time_s,
      'distanceM', a.distance_m,
      'elevationGainM', a.elevation_gain_m,
      'avgSpeedMps', a.avg_speed_mps,
      'title', a.title,
      'description', a.description,
      'avgHeartRate', case when sh.include_heart_rate then a.avg_heart_rate else null end,
      'maxHeartRate', case when sh.include_heart_rate then a.max_heart_rate else null end,
      'splits', coalesce(
        (
          select pg_catalog.jsonb_agg(
            case
              when sh.include_heart_rate then pg_catalog.jsonb_build_object(
                'index', elem.value operator(pg_catalog.->) 'index',
                'startS', elem.value operator(pg_catalog.->) 'startS',
                'endS', elem.value operator(pg_catalog.->) 'endS',
                'elapsedS', elem.value operator(pg_catalog.->) 'elapsedS',
                'movingS', elem.value operator(pg_catalog.->) 'movingS',
                'distanceM', elem.value operator(pg_catalog.->) 'distanceM',
                'avgHeartRate', elem.value operator(pg_catalog.->) 'avgHeartRate',
                'maxHeartRate', elem.value operator(pg_catalog.->) 'maxHeartRate'
              )
              else pg_catalog.jsonb_build_object(
                'index', elem.value operator(pg_catalog.->) 'index',
                'startS', elem.value operator(pg_catalog.->) 'startS',
                'endS', elem.value operator(pg_catalog.->) 'endS',
                'elapsedS', elem.value operator(pg_catalog.->) 'elapsedS',
                'movingS', elem.value operator(pg_catalog.->) 'movingS',
                'distanceM', elem.value operator(pg_catalog.->) 'distanceM'
              )
            end
            order by elem.ordinality
          )
          from pg_catalog.jsonb_array_elements(coalesce(st.splits, '[]'::pg_catalog.jsonb))
            with ordinality as elem(value, ordinality)
        ),
        '[]'::pg_catalog.jsonb
      ),
      'routePolyline', case when sh.include_route then st.route_polyline else null end,
      'privacyZones', case
        when sh.include_route then coalesce(
          (
            select pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'centerLat', z.center_lat,
                'centerLng', z.center_lng,
                'radiusM', z.radius_m
              )
            )
            from app.privacy_zones z
            where z.user_id operator(pg_catalog.=) sh.user_id
          ),
          '[]'::pg_catalog.jsonb
        )
        else '[]'::pg_catalog.jsonb
      end
    )
    from app.activity_shares sh
    join app.activities a
      on a.id operator(pg_catalog.=) sh.activity_id
     and a.user_id operator(pg_catalog.=) sh.user_id
    join app.profiles p
      on p.user_id operator(pg_catalog.=) sh.user_id
    join auth.users u
      on u.id operator(pg_catalog.=) sh.user_id
    left join app.activity_streams st
      on st.activity_id operator(pg_catalog.=) a.id
     and st.user_id operator(pg_catalog.=) a.user_id
    where sh.token operator(pg_catalog.=) p_token
      and a.deleted_at is null
      and u.deleted_at is null
      and (u.banned_until is null or u.banned_until operator(pg_catalog.<=) pg_catalog.now())
      and not exists (
        select from app.account_deletions d where d.user_id operator(pg_catalog.=) sh.user_id
      )
      and exists (
        select from app.consents c
        where c.user_id operator(pg_catalog.=) sh.user_id
          and c.purpose operator(pg_catalog.=) 'health_data'
          and c.revoked_at is null
      )
    limit 1
  $$;

revoke all on function app.public_activity_share(pg_catalog.text) from public;
grant execute on function app.public_activity_share(pg_catalog.text) to enduva_api;
