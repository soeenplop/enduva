-- Local Auth seed, run by `supabase start` on a fresh stack. LOCAL ONLY: never applied to a hosted project.
-- Everything here is synthetic. The users' application rows are in db/seed.sql.

-- Synthetic users who sign in with email + password:
--   athlete.a@example.com / enduva-local-a   full account
--   athlete.b@example.com / enduva-local-b   full account
--   athlete.c@example.com / enduva-local-c   signed up, no profile yet (the API creates it on the first request)
--   athlete.d@example.com / enduva-local-d   profile only, no settings yet
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change, email_change_token_new
)
values
  (
    '00000000-0000-0000-0000-000000000000', '0000000a-0000-4000-8000-00000000000a', 'authenticated', 'authenticated',
    'athlete.a@example.com', extensions.crypt('enduva-local-a', extensions.gen_salt('bf')), now(),
    '{"provider": "email", "providers": ["email"]}', '{}', now(), now(), '', '', '', ''
  ),
  (
    '00000000-0000-0000-0000-000000000000', '0000000b-0000-4000-8000-00000000000b', 'authenticated', 'authenticated',
    'athlete.b@example.com', extensions.crypt('enduva-local-b', extensions.gen_salt('bf')), now(),
    '{"provider": "email", "providers": ["email"]}', '{}', now(), now(), '', '', '', ''
  ),
  (
    '00000000-0000-0000-0000-000000000000', '0000000c-0000-4000-8000-00000000000c', 'authenticated', 'authenticated',
    'athlete.c@example.com', extensions.crypt('enduva-local-c', extensions.gen_salt('bf')), now(),
    '{"provider": "email", "providers": ["email"]}', '{}', now(), now(), '', '', '', ''
  ),
  (
    '00000000-0000-0000-0000-000000000000', '0000000d-0000-4000-8000-00000000000d', 'authenticated', 'authenticated',
    'athlete.d@example.com', extensions.crypt('enduva-local-d', extensions.gen_salt('bf')), now(),
    '{"provider": "email", "providers": ["email"]}', '{}', now(), now(), '', '', '', ''
  );

insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
select gen_random_uuid(), id, id::text, 'email',
  jsonb_build_object('sub', id::text, 'email', email, 'email_verified', true), now(), now(), now()
from auth.users
where email like 'athlete._@example.com';

-- B also signs in with Apple (task 0.14): the API finds this `sub` for B and none for A.
insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
values (gen_random_uuid(), '0000000b-0000-4000-8000-00000000000b', '000123.seed-apple-b.0001', 'apple',
  '{"sub": "000123.seed-apple-b.0001", "email": "athlete.b@example.com", "email_verified": true}', now(), now(), now());
