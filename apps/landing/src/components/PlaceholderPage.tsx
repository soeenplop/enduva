import { Link } from '@tanstack/react-router';
import { m } from '../paraglide/messages.js';
import { pageHead } from '../seo';
import { LegalLayout, type LegalPath } from './LegalLayout';

export interface PlaceholderPageProps {
  path: LegalPath;
  title: string;
  /** The roadmap task that delivers the final text, e.g. `G1.1`. */
  task: string;
}

/** A legal page whose final text is owned by a later task. The notice says so in both locales. */
export function PlaceholderPage({ path, title, task }: Readonly<PlaceholderPageProps>) {
  return (
    <LegalLayout path={path} title={title} lead={m.legal_lead()}>
      <section className="card legal-card legal-placeholder" aria-label={title}>
        <p className="notice" role="note">
          {m.placeholder_notice({ task })}
        </p>
        <p>{m.placeholder_body()}</p>
        <p>
          <Link to="/">{m.back_home()}</Link>
        </p>
      </section>
    </LegalLayout>
  );
}

/** Route options of a placeholder page at `path` (as in `site.mjs`): its head tags and component. */
export function placeholderRoute(path: LegalPath, title: () => string, task: string) {
  return {
    head: () =>
      pageHead({
        path,
        title: `${title()} | Enduva`,
        description: m.placeholder_description({ page: title(), task }),
      }),
    component: () => <PlaceholderPage path={path} title={title()} task={task} />,
  };
}
