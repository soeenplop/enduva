import { useEffect } from 'react';
import { Icon, type IconName } from '../components/icons';
import { m } from '../paraglide/messages.js';
import type { ActivityRow, ActivitySport } from './model';

/** A Fjord card: `surface`, outline, 12 px radius (the design's `card-elevated` has no shadow either). */
export const box = 'rounded-lg border border-border bg-surface';

export const sportIcon: Record<ActivitySport, IconName> = {
  run: 'directionsRun',
  ride: 'directionsBike',
  hike: 'hiking',
  swim_pool: 'pool',
  swim_open_water: 'pool',
};

export const sportName: Record<ActivitySport, () => string> = {
  run: m.sport_run,
  ride: m.sport_ride,
  hike: m.sport_hike,
  swim_pool: m.sport_swim_pool,
  swim_open_water: m.sport_swim_open_water,
};

export const sourceName: Record<ActivityRow['source'], () => string> = {
  healthkit: m.source_healthkit,
  fit: m.source_fit,
  gpx: m.source_gpx,
  tcx: m.source_tcx,
  manual: m.source_manual,
};

export function SportIcon({ sport }: Readonly<{ sport: ActivitySport }>) {
  return (
    <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-md border border-border bg-surface-muted text-primary">
      <Icon name={sportIcon[sport]} />
    </span>
  );
}

/**
 * Follows a server answer that no longer fits this page: null (the API refused the session, which the server dropped)
 * goes to sign-in, `account_changed` (another tab signed in as someone else) reloads for that account.
 */
export function useAccountGuard(answers: readonly unknown[], redirectTo = '/endurance') {
  const signedOut = answers.includes(null);
  const changed = answers.includes('account_changed');
  useEffect(() => {
    if (changed) window.location.reload();
    else if (signedOut) window.location.assign(`/sign-in?redirect=${encodeURIComponent(redirectTo)}`);
  }, [changed, signedOut, redirectTo]);
}

/** A failed load, announced, with a retry. */
export function LoadError({ onRetry, message }: Readonly<{ onRetry: () => void; message?: string }>) {
  return (
    <div role="alert" className={`${box} flex flex-wrap items-center justify-between gap-4 p-4`}>
      <p className="text-danger">{message ?? m.endurance_error()}</p>
      <button
        type="button"
        onClick={onRetry}
        className="rounded-md border border-border px-4 py-2 font-semibold hover:bg-surface-muted"
      >
        {m.endurance_retry()}
      </button>
    </div>
  );
}
