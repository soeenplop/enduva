import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { secondaryButton } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { m } from '../paraglide/messages.js';
import { routineOverviewQuery, routineQuery } from '../strength/queries';
import { RoutineEditor } from '../strength/RoutineEditor';

export const Route = createFileRoute('/strength/routines/$routineId')({
  head: () => ({ meta: [{ title: `${m.routine_title()} · ${m.meta_title()}` }] }),
  component: RoutinePage,
});

/** A routine in the editor; `new` starts an empty one. */
function RoutinePage() {
  const { userId } = Route.useRouteContext();
  const { routineId } = Route.useParams();
  const isNew = routineId === 'new';
  const overview = useQuery(routineOverviewQuery(userId));
  const routine = useQuery({ ...routineQuery(userId, routineId), enabled: !isNew });
  useAccountGuard([overview.data, routine.data], `/strength/routines/${routineId}`);
  const back = (
    <>
      {isNew && (
        <Link to="/strength/routines/generate" className={`${secondaryButton} min-h-11 gap-2`}>
          {m.routine_generate()}
        </Link>
      )}
      <Link to="/strength/routines" className={`${secondaryButton} min-h-11 gap-2`}>
        <Icon name="arrowBack" size={18} />
        {m.routines_back()}
      </Link>
    </>
  );
  const header = (title: string) => <PageHeader id="routine-title" title={title} actions={back} />;
  if (overview.isError || routine.isError)
    return <LoadError onRetry={() => void Promise.all([overview.refetch(), routine.refetch()])} />;
  const folders = typeof overview.data === 'object' && overview.data !== null ? overview.data.folders : null;
  const data = isNew ? null : routine.data;
  if (folders === null || data === undefined) return <p className="text-muted">{m.strength_loading()}</p>;
  if (data === 'not_found' || data === 'account_changed')
    return (
      <>
        {header(m.routine_not_found())}
        <p className={`${box} mx-auto w-full max-w-4xl p-4 text-muted`}>{m.routine_not_found_body()}</p>
      </>
    );
  return (
    <>
      {header(data === null ? m.routine_new() : data.name)}
      <div className="mx-auto w-full max-w-4xl">
        {/* No key: after the first save of a new routine, the editor stays as it is under the routine's own URL. */}
        <RoutineEditor userId={userId} routine={data} folders={folders} />
      </div>
    </>
  );
}
