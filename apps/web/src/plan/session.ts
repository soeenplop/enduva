import type { ActivitySport } from '../activities/model';
import { sportIcon, sportName } from '../activities/ui';
import type { IconName } from '../components/icons';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';

// How a planned session shows, in the plan calendar and on the coach's cards.

type Session = { readonly kind: string; readonly sport: string | null; readonly title: string | null };

const isSport = (sport: string | null): sport is ActivitySport => sport !== null && sport in sportName;

/** The session's name: its title, else its sport or kind. */
export function sessionName(session: Session): string {
  if (session.title !== null) return session.title;
  if (session.kind === 'endurance' && isSport(session.sport)) return sportName[session.sport]();
  if (session.kind === 'strength') return m.plan_kind_strength();
  if (session.kind === 'rest') return m.plan_kind_rest();
  return m.plan_kind_other();
}

export function sessionIcon(session: Session): IconName {
  if (session.kind === 'endurance' && isSport(session.sport)) return sportIcon[session.sport];
  if (session.kind === 'strength') return 'fitnessCenter';
  return 'calendarMonth';
}

/** "45 min · 10 km" from the session's targets, with "Z2" if a zone is given; empty without any. */
export function targetLine({
  durationS,
  distanceM,
  zone,
}: Readonly<{ durationS: number | null; distanceM: number | null; zone?: number | null }>): string {
  const parts: string[] = [];
  if (durationS !== null) parts.push(m.plan_target_minutes({ minutes: String(Math.round(durationS / 60)) }));
  if (distanceM !== null)
    parts.push(
      m.plan_target_km({
        km: new Intl.NumberFormat(getLocale(), { maximumFractionDigits: 1 }).format(distanceM / 1000),
      }),
    );
  if (zone != null) parts.push(`Z${zone}`);
  return parts.join(' · ');
}
