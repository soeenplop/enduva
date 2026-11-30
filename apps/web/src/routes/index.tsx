import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { viewerQuery } from '../auth/queries';
import { card, eyebrow, pageLead, pageTitle, primaryButton, secondaryButton } from '../components/form';
import { m } from '../paraglide/messages.js';

export interface HomeSearch {
  /** Set after a sign-out Auth couldn't confirm (`signOut` answered `revoked: false`). */
  readonly signedOut?: 'local';
}

export const Route = createFileRoute('/')({
  validateSearch: (search: Record<string, unknown>): HomeSearch =>
    search['signedOut'] === 'local' ? { signedOut: 'local' } : {},
  component: Home,
});

function Home() {
  const { signedOut } = Route.useSearch();
  const { data: viewer } = useQuery(viewerQuery);
  return (
    <>
      {/* Here, not on /sign-in: home never redirects, so the notice also shows when another tab has signed in since. */}
      {signedOut === 'local' && (
        <p role="status" className="mb-6 text-warning">
          {m.sign_out_not_confirmed()}
        </p>
      )}
      {viewer ? <Today /> : <Welcome />}
    </>
  );
}

function Welcome() {
  return (
    <section aria-labelledby="home-title" className="max-w-prose">
      <h1 id="home-title" className={`mb-4 ${pageTitle}`}>
        {m.home_title()}
      </h1>
      <p className="mb-6 text-lead font-normal text-muted max-lg:text-small">{m.home_lead()}</p>
      <Link to="/sign-in" className={primaryButton}>
        {m.nav_sign_in()}
      </Link>
    </section>
  );
}

/**
 * The "Today" dashboard of the Stitch web concept, as an honest empty state: one card per pillar says what will
 * appear there and that it isn't available yet. No sample numbers. Each card gets real content with its feature
 * (training load 1.12c, strength logging in Phase 2, nutrition in Phase 3).
 */
function Today() {
  const pillars = [
    {
      id: 'endurance',
      color: 'text-primary',
      label: m.today_endurance(),
      title: m.today_endurance_title(),
      text: m.today_endurance_text(),
    },
    {
      id: 'strength',
      color: 'text-secondary',
      label: m.today_strength(),
      title: m.today_strength_title(),
      text: m.today_strength_text(),
    },
    {
      id: 'nutrition',
      color: 'text-muted',
      label: m.today_nutrition(),
      title: m.today_nutrition_title(),
      text: m.today_nutrition_text(),
    },
  ];
  return (
    <section aria-labelledby="today-title" className="flex flex-col gap-4 lg:gap-6">
      <div className="max-w-prose">
        <h1 id="today-title" className={`mb-2 ${pageTitle}`}>
          {m.today_title()}
        </h1>
        <p className={pageLead}>{m.today_lead()}</p>
      </div>
      <ul className="grid gap-4 md:grid-cols-3">
        {pillars.map((pillar) => (
          <li key={pillar.id} className={`${card} flex flex-col gap-2`}>
            <p className={`${eyebrow} ${pillar.color}`}>{pillar.label}</p>
            <h2 className="text-lead">{pillar.title}</h2>
            <p className="flex-1 text-small text-muted">{pillar.text}</p>
            <p className="mt-2 border-t border-border pt-3">
              <span className="rounded-sm bg-surface-strong px-2 py-1 text-caption font-semibold text-muted">
                {m.today_soon()}
              </span>
            </p>
          </li>
        ))}
      </ul>
      <div className={`${card} flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between`}>
        <div>
          <h2 className="text-lead">{m.today_details_title()}</h2>
          <p className="text-small text-muted">{m.today_details_text()}</p>
        </div>
        <Link to="/profile" className={`${secondaryButton} shrink-0`}>
          {m.today_details_link()}
        </Link>
      </div>
    </section>
  );
}
