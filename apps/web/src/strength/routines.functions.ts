import {
  createRoutineFolder,
  deleteRoutineFolder,
  listRoutineFolders,
  listRoutines,
  type RoutineFolder,
  type RoutineFolderList,
  type RoutineList,
} from '@enduva/api-client';
import { RoutineFolderData } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { sessionMiddleware } from '../auth/middleware';
import { callApi } from './api.server';

// Routines and folders over REST (task 2.2d) for the routine pages (task 2.4c). A write replaces the whole state; a
// delete sends the version it read as `If-Match`, and a `412` (`conflict`) means a device or another tab saved
// meanwhile. Routines are plans, not health data: no consent needed.

const UserInput = z.object({ userId: z.uuid() });
const VersionedInput = UserInput.extend({ id: z.uuid(), version: z.int().min(1) });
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
