import type { ActivityImport } from '@enduva/api-client';
import { Link } from '@tanstack/react-router';
import { formatStart } from '../activities/format';
import { box } from '../activities/ui';
import { Icon } from '../components/icons';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { importErrorMessage, importFormatLabel, importStatusLabel, isCancelledImport } from './messages';
import { isImportPending } from './upload';

function statusBadgeClass(item: Pick<ActivityImport, 'status' | 'duplicate' | 'error'>): string {
  if (isCancelledImport(item)) return 'bg-surface-muted text-muted';
  if (item.status === 'failed') return 'bg-surface-muted text-danger';
  if (item.status === 'done') return item.duplicate ? 'bg-surface-muted text-muted' : 'bg-surface-muted text-primary';
  if (isImportPending(item)) return 'bg-primary-container text-on-primary-container';
  return 'bg-surface-muted text-muted';
}

function statusIcon(item: Pick<ActivityImport, 'status' | 'error'>) {
  if (item.status === 'done') return <Icon name="checkCircle" size={20} />;
  if (isCancelledImport(item)) return <Icon name="close" size={20} />;
  if (item.status === 'failed') return <Icon name="error" size={20} />;
  if (isImportPending(item)) return <Icon name="hourglassTop" size={20} />;
  return <Icon name="description" size={20} />;
}

/**
 * Recent file imports from `GET /v1/activity-imports` (newest first). Stays in sync across page reloads so an
 * in-flight parse remains visible until it finishes.
 */
export function ImportHistory({
  items,
  timeZone,
  isPending,
  isError,
  onRetry,
}: Readonly<{
  items: readonly ActivityImport[];
  timeZone: string;
  isPending: boolean;
  isError: boolean;
  onRetry: () => void;
}>) {
  const locale = getLocale();
  if (isError && items.length === 0) {
    return (
      <div role="alert" className={`${box} flex flex-wrap items-center justify-between gap-4 p-4`}>
        <p className="text-danger">{m.import_history_error()}</p>
        <button
          type="button"
          onClick={onRetry}
          className="rounded-md border border-border px-4 py-2 font-semibold hover:bg-surface-muted"
        >
          {m.import_retry()}
        </button>
      </div>
    );
  }
  if (!isPending && items.length === 0) return null;

  return (
    <section aria-labelledby="import-history-title" aria-busy={isPending} className="flex flex-col gap-3">
      <h2 id="import-history-title" className="text-lead">
        {m.import_history_title()}
      </h2>
      {isPending ? (
        <p role="status" className="text-small text-muted">
          {m.import_history_loading()}
        </p>
      ) : (
        <div className={`${box} overflow-hidden`}>
          <ul className="divide-y divide-border">
            {items.map((item) => {
              const cancelled = isCancelledImport(item);
              const iconTone = cancelled ? 'text-muted' : item.status === 'failed' ? 'text-danger' : 'text-primary';
              return (
                <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
                  <div className="flex min-w-0 items-center gap-3">
                    <span
                      className={`inline-flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-surface-muted ${iconTone}`}
                    >
                      {statusIcon(item)}
                    </span>
                    <div className="flex min-w-0 flex-col">
                      <span className="text-label font-semibold break-words">{importFormatLabel(item.format)}</span>
                      <time dateTime={item.createdAt} className="text-small text-muted">
                        {formatStart(item.createdAt, locale, timeZone)}
                      </time>
                      {item.status === 'failed' && !cancelled && item.error !== null && (
                        <p className="text-small text-danger">{importErrorMessage(item.error)}</p>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <span
                      className={`inline-flex items-center rounded-pill px-2.5 py-1 text-caption font-semibold ${statusBadgeClass(item)}`}
                    >
                      {importStatusLabel(item)}
                    </span>
                    {item.status === 'done' && (
                      <Link to="/endurance" className="text-small font-semibold text-primary underline">
                        {m.import_view_activities()}
                      </Link>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
