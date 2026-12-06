import {
  createRoutine,
  createRoutineFolder,
  deleteRoutine,
  deleteRoutineFolder,
  getRoutine,
  getRoutineProgression,
  listRoutineFolders,
  listRoutines,
  replaceRoutine,
  type Routine,
  type RoutineData as RoutineBody,
  type RoutineFolder,
  type RoutineFolderList,
  type RoutineList,
  type RoutineProgression,
} from '@enduva/api-client';
import { RoutineData, RoutineFolderData } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { sessionMiddleware } from '../auth/middleware';
import { callApi } from './api.server';

// Routines and folders over REST (task 2.2d) for the routine editor (task 2.4c). A write replaces the whole state; an
// edit or delete sends the version it started from as `If-Match`, and a `412` (`conflict`) means a device or another
// tab saved meanwhile. Routines are plans, not health data: no consent needed.

const UserInput = z.object({ userId: z.uuid() });
const IdInput = UserInput.extend({ id: z.uuid() });
const VersionedInput = IdInput.extend({ version: z.int().min(1) });
const SaveInput = UserInput.extend({
  id: z.uuid().optional(),
  version: z.int().min(1).optional(),
  routine: RoutineData,
});
const FolderInput = UserInput.extend({ folder: RoutineFolderData });

const ifMatch = (version: number) => ({ 'If-Match': `"${version}"` });

/** The user's folders and routines, by sort order, then name. */
export const getRoutineOverview = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UserInput>) => UserInput.parse(input))
  .handler(async ({ context, data: { userId } }) => {
    const [folders, routines] = await Promise.all([
      callApi(
        context.session,
        userId,
        'GET /v1/routine-folders',
        listRoutineFolders,
        200,
        (res) => res.data as RoutineFolderList,
      ),
      callApi(context.session, userId, 'GET /v1/routines', listRoutines, 200, (res) => res.data as RoutineList),
    ]);
    if (!folders.ok) return folders;
    if (!routines.ok) return routines;
    return { ok: true as const, data: { folders: folders.data.items, routines: routines.data.items } };
  });

export const getRoutineDetail = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof IdInput>) => IdInput.parse(input))
  .handler(({ context, data: { userId, id } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/routines/{id}',
      (o) => getRoutine(id, o),
      200,
      (res) => res.data as Routine,
    ),
  );

/** Creates the routine (no `id`) or replaces it if it is still at `version`. */
export const saveRoutine = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof SaveInput>) => SaveInput.parse(input))
  .handler(({ context, data: { userId, id, version, routine } }) => {
    const body = routine as RoutineBody;
    if (id === undefined)
      return callApi(
        context.session,
        userId,
        'POST /v1/routines',
        (o) => createRoutine(body, o),
        201,
        (res) => res.data as Routine,
      );
    return callApi(
      context.session,
      userId,
      'PUT /v1/routines/{id}',
      (o) => replaceRoutine(id, body, ifMatch(version ?? 1), o),
      200,
      (res) => res.data as Routine,
    );
  });

export const removeRoutine = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof VersionedInput>) => VersionedInput.parse(input))
  .handler(({ context, data: { userId, id, version } }) =>
    callApi(
      context.session,
      userId,
      'DELETE /v1/routines/{id}',
      (o) => deleteRoutine(id, ifMatch(version), o),
      204,
      () => true as const,
    ),
  );

export const addRoutineFolder = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof FolderInput>) => FolderInput.parse(input))
  .handler(({ context, data: { userId, folder } }) =>
    callApi(
      context.session,
      userId,
      'POST /v1/routine-folders',
      (o) => createRoutineFolder(folder, o),
      201,
      (res) => res.data as RoutineFolder,
    ),
  );

/** Deletes the folder; its routines stay and count as unfiled. */
export const removeRoutineFolder = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof VersionedInput>) => VersionedInput.parse(input))
  .handler(({ context, data: { userId, id, version } }) =>
    callApi(
      context.session,
      userId,
      'DELETE /v1/routine-folders/{id}',
      (o) => deleteRoutineFolder(id, ifMatch(version), o),
      204,
      () => true as const,
    ),
  );

/** Double-progression suggestions from the last workouts (task 2.11): no AI, works without the health-data consent. */
export const getProgression = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof IdInput>) => IdInput.parse(input))
  .handler(({ context, data: { userId, id } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/routines/{id}/progression',
      (o) => getRoutineProgression(id, o),
      200,
      (res) => res.data as RoutineProgression,
    ),
  );
