import { Link, useNavigate } from '@tanstack/react-router';
import type { FormEvent } from 'react';
import { controlClass, formText, useHydrated } from '../components/form';
import { m } from '../paraglide/messages.js';
import { type EnduranceSearch, sports } from './search';
import { isDay } from './time';
import { box, sportName } from './ui';

const chip = 'inline-flex min-h-11 items-center rounded-md px-4 py-1 text-caption font-semibold';
const chipOff = `${chip} bg-surface-muted text-muted hover:bg-surface-strong hover:text-text`;
const chipOn = `${chip} bg-primary text-on-primary`;
const tab = 'inline-flex min-h-9 items-center rounded-md border px-4 py-1 text-caption font-semibold';

/**
 * The design's filter bar: sport chips and the list/calendar switch, as links (they change the URL), plus the list's
 * date range. The router marks the link of each current choice with `aria-current="page"`.
 */
export function Filters({ search }: Readonly<{ search: EnduranceSearch }>) {
  const navigate = useNavigate({ from: '/endurance' });
  const hydrated = useHydrated();
  const list = search.view !== 'calendar';

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const day = (name: string) => {
      const value = formText(form, name);
      return isDay(value) ? value : undefined;
    };
    void navigate({ search: (prev) => ({ ...prev, from: day('from'), to: day('to') }) });
  }

  return (
    <section className={`${box} flex flex-col gap-4 p-4`}>
      <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
        <ul aria-label={m.endurance_sport_label()} className="flex flex-wrap items-center gap-1">
          {[undefined, ...sports].map((sport) => (
            <li key={sport ?? 'all'}>
              <Link
                from="/endurance"
                to="."
                search={(prev) => ({ ...prev, sport })}
                activeOptions={{ explicitUndefined: true }}
                className={search.sport === sport ? chipOn : chipOff}
              >
                {sport === undefined ? m.endurance_sport_all() : sportName[sport]()}
              </Link>
            </li>
          ))}
        </ul>
        <ul
          aria-label={m.endurance_view_label()}
          className="inline-flex self-start rounded-md border border-border bg-surface-muted p-1"
        >
          {(['list', 'calendar'] as const).map((view) => {
            const active = (view === 'list') === list;
            return (
              <li key={view}>
                <Link
                  from="/endurance"
                  to="."
                  search={(prev) => ({ ...prev, view: view === 'calendar' ? view : undefined })}
                  activeOptions={{ explicitUndefined: true }}
                  className={`${tab} ${active ? 'border-border bg-surface text-primary' : 'border-transparent text-muted hover:text-text'}`}
                >
                  {view === 'list' ? m.endurance_view_list() : m.endurance_view_calendar()}
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
      {list && (
        // A GET form: before hydration it still filters, by loading the URL.
        <form
          key={`${search.from ?? ''}/${search.to ?? ''}`}
          action="/endurance"
          className="flex flex-wrap items-end gap-4 border-t border-border pt-4"
          onSubmit={hydrated ? apply : undefined}
        >
          {search.sport !== undefined && <input type="hidden" name="sport" value={search.sport} />}
          <label className="flex flex-col gap-1 text-small font-semibold">
            {m.endurance_from()}
            <input type="date" name="from" defaultValue={search.from} className={controlClass} />
          </label>
          <label className="flex flex-col gap-1 text-small font-semibold">
            {m.endurance_to()}
            <input type="date" name="to" defaultValue={search.to} className={controlClass} />
          </label>
          <button
            type="submit"
            className="min-h-11 rounded-md border border-primary px-4 py-2 font-semibold text-primary hover:bg-surface-muted"
          >
            {m.endurance_apply()}
          </button>
          {(search.from !== undefined || search.to !== undefined || search.sport !== undefined) && (
            <Link to="/endurance" className="min-h-11 py-2 font-semibold text-primary underline">
              {m.endurance_reset()}
            </Link>
          )}
        </form>
      )}
    </section>
  );
}
