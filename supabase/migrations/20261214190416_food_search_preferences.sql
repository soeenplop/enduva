set role enduva_owner;
ALTER TABLE "app"."profiles" ADD COLUMN "food_search" jsonb DEFAULT '{"country":"DACH","retailers":[]}'::jsonb NOT NULL;
grant update (food_search) on app.profiles to enduva_api;
reset role;
