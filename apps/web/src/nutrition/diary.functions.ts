import {
  createCustomFood,
  createDiaryEntry,
  createFavouriteFood,
  createWaterEntry,
  type CustomFood,
  type CustomFoodList,
  deleteCustomFood,
  deleteDiaryEntry,
  deleteFavouriteFood,
  deleteWaterEntry,
  type DiaryDay,
  type DiaryEntry,
  type DiaryRecentList,
  type FavouriteFoodList,
  getDiaryDay,
  getDiaryEntry,
  listCustomFoods,
  listDiaryRecents,
  listFavouriteFoods,
  replaceCustomFood,
  replaceDiaryEntry,
} from '@enduva/api-client';
import { CustomFoodData, DiaryEntryData, DiaryFoodSource, FavouriteFoodData, WaterEntryData } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { sessionMiddleware } from '../auth/middleware';
import { callApi } from '../strength/api.server';

// The nutrition diary over REST (task 3.3) for the diary pages (task 3.6). Diary and water entries are health data:
// reading or writing them without the `health_data` consent answers `consent_required`, deleting works without it.
// Edits and deletes name the version they saw (`If-Match`); a newer one answers `conflict`.

const UserInput = z.object({ userId: z.uuid() });
const LastLoggedInput = z.object({ userId: z.uuid(), foodSource: DiaryFoodSource, foodRef: z.string().min(1).max(64) });
const DayInput = z.object({ userId: z.uuid(), date: z.iso.date() });
const IdInput = z.object({ userId: z.uuid(), id: z.uuid() });
const VersionInput = z.object({ userId: z.uuid(), id: z.uuid(), version: z.int().min(1) });
const EntryInput = z.object({ userId: z.uuid(), entry: DiaryEntryData });
const ReplaceEntryInput = VersionInput.extend({ entry: DiaryEntryData });
const WaterInput = z.object({ userId: z.uuid(), water: WaterEntryData });
const FavouriteInput = z.object({ userId: z.uuid(), favourite: FavouriteFoodData });
const CustomFoodInput = z.object({ userId: z.uuid(), food: CustomFoodData });
const ReplaceCustomFoodInput = VersionInput.extend({ food: CustomFoodData });

const ifMatch = (version: number) => ({ 'If-Match': `"${version}"` });
const done = () => true as const;
// The contracts' parsed payloads and the generated client's types describe the same JSON; the client's optional
// fields are `?: T`, the contracts' `T | null` with a default, so the call casts.
type Payload<F extends (...args: never[]) => unknown, I extends number = 0> = Parameters<F>[I];

/** One day: its entries by meal, its water and the totals. */
export const getDay = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof DayInput>) => DayInput.parse(input))
  .handler(({ context, data: { userId, date } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/diary/days/{date}',
      (o) => getDiaryDay(date, o),
      200,
      (res) => res.data as DiaryDay,
    ),
  );

/** The foods logged most recently, each as last logged. */
export const getRecents = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UserInput>) => UserInput.parse(input))
  .handler(({ context, data: { userId } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/diary/recents',
      (o) => listDiaryRecents({ limit: 20 }, o),
      200,
      (res) => res.data as DiaryRecentList,
    ),
  );

/** The last-logged diary entry for one specific food (empty list if never logged). */
export const getLastLoggedFood = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof LastLoggedInput>) => LastLoggedInput.parse(input))
  .handler(({ context, data: { userId, foodSource, foodRef } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/diary/recents',
      (o) => listDiaryRecents({ foodSource, foodRef }, o),
      200,
      (res) => res.data as DiaryRecentList,
    ),
  );

export const getEntry = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof IdInput>) => IdInput.parse(input))
  .handler(({ context, data: { userId, id } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/diary/entries/{id}',
      (o) => getDiaryEntry(id, o),
      200,
      (res) => res.data as DiaryEntry,
    ),
  );

/** Logs a food or a quick-add with the snapshot the client computed. */
export const addEntry = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof EntryInput>) => EntryInput.parse(input))
  .handler(({ context, data: { userId, entry } }) =>
    callApi(
      context.session,
      userId,
      'POST /v1/diary/entries',
      (o) => createDiaryEntry(entry as Payload<typeof createDiaryEntry>, o),
      201,
      (res) => res.data as DiaryEntry,
    ),
  );

export const editEntry = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof ReplaceEntryInput>) => ReplaceEntryInput.parse(input))
  .handler(({ context, data: { userId, id, version, entry } }) =>
    callApi(
      context.session,
      userId,
      'PUT /v1/diary/entries/{id}',
      (o) => replaceDiaryEntry(id, entry as Payload<typeof replaceDiaryEntry, 1>, ifMatch(version), o),
      200,
      (res) => res.data as DiaryEntry,
    ),
  );

export const removeEntry = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof VersionInput>) => VersionInput.parse(input))
  .handler(({ context, data: { userId, id, version } }) =>
    callApi(
      context.session,
      userId,
      'DELETE /v1/diary/entries/{id}',
      (o) => deleteDiaryEntry(id, ifMatch(version), o),
      204,
      done,
    ),
  );

export const addWater = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof WaterInput>) => WaterInput.parse(input))
  .handler(({ context, data: { userId, water } }) =>
    callApi(context.session, userId, 'POST /v1/diary/water', (o) => createWaterEntry(water, o), 201, done),
  );

export const removeWater = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof VersionInput>) => VersionInput.parse(input))
  .handler(({ context, data: { userId, id, version } }) =>
    callApi(
      context.session,
      userId,
      'DELETE /v1/diary/water/{id}',
      (o) => deleteWaterEntry(id, ifMatch(version), o),
      204,
      done,
    ),
  );

export const getFavourites = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UserInput>) => UserInput.parse(input))
  .handler(({ context, data: { userId } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/favourite-foods',
      (o) => listFavouriteFoods(o),
      200,
      (res) => res.data as FavouriteFoodList,
    ),
  );

export const addFavourite = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof FavouriteInput>) => FavouriteInput.parse(input))
  .handler(({ context, data: { userId, favourite } }) =>
    callApi(context.session, userId, 'POST /v1/favourite-foods', (o) => createFavouriteFood(favourite, o), 201, done),
  );

export const removeFavourite = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof VersionInput>) => VersionInput.parse(input))
  .handler(({ context, data: { userId, id, version } }) =>
    callApi(
      context.session,
      userId,
      'DELETE /v1/favourite-foods/{id}',
      (o) => deleteFavouriteFood(id, ifMatch(version), o),
      204,
      done,
    ),
  );

export const getCustomFoods = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UserInput>) => UserInput.parse(input))
  .handler(({ context, data: { userId } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/custom-foods',
      (o) => listCustomFoods(o),
      200,
      (res) => res.data as CustomFoodList,
    ),
  );

export const addCustomFood = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof CustomFoodInput>) => CustomFoodInput.parse(input))
  .handler(({ context, data: { userId, food } }) =>
    callApi(
      context.session,
      userId,
      'POST /v1/custom-foods',
      (o) => createCustomFood(food as Payload<typeof createCustomFood>, o),
      201,
      (res) => res.data as CustomFood,
    ),
  );

export const editCustomFood = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof ReplaceCustomFoodInput>) => ReplaceCustomFoodInput.parse(input))
  .handler(({ context, data: { userId, id, version, food } }) =>
    callApi(
      context.session,
      userId,
      'PUT /v1/custom-foods/{id}',
      (o) => replaceCustomFood(id, food as Payload<typeof replaceCustomFood, 1>, ifMatch(version), o),
      200,
      (res) => res.data as CustomFood,
    ),
  );

export const removeCustomFood = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof VersionInput>) => VersionInput.parse(input))
  .handler(({ context, data: { userId, id, version } }) =>
    callApi(
      context.session,
      userId,
      'DELETE /v1/custom-foods/{id}',
      (o) => deleteCustomFood(id, ifMatch(version), o),
      204,
      done,
    ),
  );
