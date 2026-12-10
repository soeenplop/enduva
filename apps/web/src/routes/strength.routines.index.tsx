import type { Routine, RoutineFolder } from '@enduva/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { controlClass, formText, primaryButton, secondaryButton, useHydrated } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { m } from '../paraglide/messages.js';
import { leaveOnSessionError, routineOverviewQuery, settle } from '../strength/queries';
import { addRoutineFolder, removeRoutineFolder } from '../strength/routines.functions';
import { StrengthTabs } from '../strength/StrengthTabs';

export const Route = createFileRoute('/strength/routines/')({
  head: () => ({ meta: [{ title: `${m.routines_title()} · ${m.meta_title()}` }] }),
  component: RoutinesPage,
});

/** The user's routines by folder (task 2.4c); routines without a live folder come last as "Unfiled". */
function RoutinesPage() {
  const { userId } = Route.useRouteContext();
  const query = useQuery(routineOverviewQuery(userId));
  useAccountGuard([query.data], '/strength/routines');
  const overview = typeof query.data === 'object' ? query.data : null;
  const folderIds = new Set(overview?.folders.map((folder) => folder.id));
  const inFolder = (id: string | null) =>
    overview?.routines.filter((r) =>
      id === null ? r.folderId === null || !folderIds.has(r.folderId) : r.folderId === id,
    ) ?? [];
  return (
    <>
      <PageHeader
        id="routines-title"
        title={m.routines_title()}
        subtitle={m.routines_subtitle()}
        actions={
          <>
            <Link to="/strength/routines/generate" className={`${secondaryButton} min-h-11 gap-2`}>
              {m.routine_generate()}
            </Link>
            <Link
              to="/strength/routines/$routineId"
              params={{ routineId: 'new' }}
              className={`${primaryButton} min-h-11 gap-2`}
            >
              <Icon name="add" size={18} />
              {m.routine_new()}
            </Link>
          </>
        }
      />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        <StrengthTabs />
        {query.isError && <LoadError onRetry={() => void query.refetch()} />}
        {query.isPending && <p className="text-muted">{m.strength_loading()}</p>}
        {overview !== null && (
          <>
            {overview.routines.length === 0 && <p className={`${box} p-4 text-muted`}>{m.routines_empty()}</p>}
            {overview.folders.map((folder) => (
              <FolderSection key={folder.id} userId={userId} folder={folder} routines={inFolder(folder.id)} />
            ))}
            <FolderSection userId={userId} folder={null} routines={inFolder(null)} />
            <NewFolder userId={userId} />
          </>
        )}
      </div>
    </>
  );
}

function FolderSection({
  userId,
  folder,
  routines,
}: Readonly<{ userId: string; folder: RoutineFolder | null; routines: Routine[] }>) {
  const queryClient = useQueryClient();
  const [failed, setFailed] = useState(false);
  const name = folder?.name ?? m.routines_unfiled();
  if (folder === null && routines.length === 0) return null;
  async function remove(folder: RoutineFolder) {
    const result = await settle(removeRoutineFolder({ data: { userId, id: folder.id, version: folder.version } }));
    if (!result.ok && leaveOnSessionError(result.error, '/strength/routines')) return;
    setFailed(!result.ok && result.error !== 'not_found');
    void queryClient.invalidateQueries({ queryKey: ['routines', userId] });
  }
  return (
    <section aria-label={name} className={`${box} flex flex-col`}>
      <div className="flex items-center justify-between gap-4 border-b border-border px-4 py-2">
        <h2 className="text-lead font-bold">{name}</h2>
        {folder !== null && routines.length === 0 && (
          <button type="button" className="text-small font-semibold text-danger" onClick={() => void remove(folder)}>
            {m.routines_folder_delete()}
          </button>
        )}
      </div>
      {failed && (
        <p role="alert" className="px-4 pt-2 text-danger">
          {m.strength_save_error()}
        </p>
      )}
      {routines.length === 0 ? (
        <p className="p-4 text-small text-muted">{m.routines_folder_empty()}</p>
      ) : (
        <ul className="divide-y divide-border">
          {routines.map((routine) => (
            <li key={routine.id}>
              <Link
                to="/strength/routines/$routineId"
                params={{ routineId: routine.id }}
                className="flex min-h-14 items-center justify-between gap-4 px-4 py-2 hover:bg-surface-muted"
              >
                <span className="truncate font-semibold">{routine.name}</span>
                <span className="shrink-0 text-small text-muted">
                  {m.routines_exercise_count({ count: String(routine.exercises.length) })}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function NewFolder({ userId }: Readonly<{ userId: string }>) {
  const queryClient = useQueryClient();
  const hydrated = useHydrated();
  const [status, setStatus] = useState<'idle' | 'pending' | 'failed'>('idle');
  const submitting = useRef(false);
  async function submit(form: HTMLFormElement) {
    const name = formText(new FormData(form), 'name').trim();
    if (submitting.current || name === '') return;
    submitting.current = true;
    setStatus('pending');
    try {
      const result = await settle(addRoutineFolder({ data: { userId, folder: { name, sortOrder: 0 } } }));
      if (!result.ok && leaveOnSessionError(result.error, '/strength/routines')) return;
      setStatus(result.ok ? 'idle' : 'failed');
      if (result.ok) form.reset();
      void queryClient.invalidateQueries({ queryKey: ['routines', userId] });
    } finally {
      submitting.current = false;
    }
  }
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(event.currentTarget);
      }}
    >
      <label className="flex min-w-48 flex-1 flex-col gap-1 text-small font-semibold">
        {m.routines_folder_name()}
        <input name="name" required maxLength={100} className={controlClass} />
      </label>
      <button type="submit" className={`${secondaryButton} h-11`} disabled={!hydrated || status === 'pending'}>
        {m.routines_folder_add()}
      </button>
      {status === 'failed' && (
        <p role="alert" className="w-full text-danger">
          {m.strength_save_error()}
        </p>
      )}
    </form>
  );
}
