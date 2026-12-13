-- When the user chose the profile's language (#517). Hand-written.
--
-- A profile gets the column default `de` on creation, which nobody chose. The API stamps `locale_set_at` whenever a
-- `PATCH /v1/me` sets `locale` (the web's onboarding and language switch), and clients apply the profile's language
-- only once it is set. For existing profiles only a non-default locale is known to be a choice: an `en` must have been
-- set, while a `de` may be the default, so it stays unset until the user picks a language again.

update app.profiles set locale_set_at = now() where locale <> 'de';

grant update (locale_set_at) on app.profiles to enduva_api, enduva_worker;
