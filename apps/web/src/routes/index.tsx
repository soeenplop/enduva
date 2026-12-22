import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { viewerQuery } from '../auth/queries';
import { pageTitle, primaryButton } from '../components/form';
import { Today } from '../components/Today';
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
      {viewer ? <Today userId={viewer.id} /> : <Welcome />}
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
