-- Sign in with Apple tokens (task 0.14): ownership, RLS, grants and the updated_at trigger of app.apple_tokens.
-- Hand-written.
--
-- Flow: the API exchanges an Apple authorization code (iOS sign-in, web re-auth) or checks the provider refresh token
-- of a web sign-in, encrypts the refresh token and upserts it for (user, client ID). Account deletion: the worker
-- reads the user's tokens, revokes each with Apple under its own client ID, and the profile cascade removes them.
-- The data export lists the rows without the ciphertext (src/data-export in apps/api).

-- Ownership and RLS -----------------------------------------------------------------------------------------------

alter table app.apple_tokens owner to enduva_owner;
alter table app.apple_tokens enable row level security;
alter table app.apple_tokens force row level security;

create policy own_rows on app.apple_tokens for all to enduva_api, enduva_worker
  using (user_id = (select app.current_user_id()))
  with check (user_id = (select app.current_user_id()));

create trigger set_updated_at before update on app.apple_tokens
  for each row execute function app.set_updated_at();

-- Grants ----------------------------------------------------------------------------------------------------------
--
-- The API stores and replaces a token (an upsert needs select for the conflict check) and reads which client IDs
-- have one. The worker reads the tokens to revoke them; rows go with the profile cascade.

grant select, insert (user_id, client_id, refresh_token_ciphertext),
  update (refresh_token_ciphertext) on app.apple_tokens to enduva_api;
grant select on app.apple_tokens to enduva_worker;

-- Apple identity ----------------------------------------------------------------------------------------------------
--
-- The `sub` of the user's Apple identity, or null without one. The API needs it to tell whether the account signs in
-- with Apple (account deletion must revoke the authorization then) and to accept only tokens of that same Apple ID.
-- Access tokens don't carry identities, and auth.identities is readable only by the migration role, so this is a
-- second SECURITY DEFINER function, built like app.auth_session_active() (owner postgres, safe search path).

create function app.apple_subject() returns pg_catalog.text
  language sql
  stable
  security definer
  set search_path = pg_catalog, pg_temp
  as $$
    select i.provider_id
    from auth.identities i
    where i.user_id operator(pg_catalog.=) app.current_user_id()
      and i.provider operator(pg_catalog.=) 'apple'
    order by i.created_at
    limit 1
  $$;

revoke all on function app.apple_subject() from public;
grant execute on function app.apple_subject() to enduva_api;
