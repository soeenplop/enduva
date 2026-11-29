-- Onboarding and consent (task 0.13a): grants for the new columns. Hand-written.
--
-- The API records where a consent was granted or withdrawn (`granted_source`, `revoked_source`) and lets the user
-- edit their onboarding goals. The worker may edit goals like the other user-editable profile columns. Consent rows
-- still go only with the account (the cascade from `profiles` in the account purge).

grant insert (granted_source), update (revoked_source) on app.consents to enduva_api;
grant insert (goals), update (goals) on app.profiles to enduva_api;
grant update (goals) on app.profiles to enduva_worker;
