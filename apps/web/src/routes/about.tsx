import { FOOD_ATTRIBUTIONS } from '@enduva/contracts';
import { createFileRoute } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { buildCommit, type SitePage, sitePageUrl, sourceRepository } from '../about/links';
import { card, pageLead, pageTitle } from '../components/form';
import { Attributions } from '../nutrition/ui';
import { m } from '../paraglide/messages.js';

export const Route = createFileRoute('/about')({
  head: () => ({ meta: [{ title: `${m.about_title()} · ${m.meta_title()}` }] }),
  component: AboutPage,
});

const link = 'text-label font-semibold text-primary underline';

/** The legal pages on the public site; their texts live there (task G1.1), the app only links them. */
const legalPages: readonly { page: SitePage; label: () => string }[] = [
  { page: 'privacy', label: m.about_privacy },
  { page: 'terms', label: m.about_terms },
  { page: 'disclaimer', label: m.about_disclaimer },
  { page: 'imprint', label: m.about_imprint },
];

function Section({ id, title, children }: Readonly<{ id: string; title: string; children: ReactNode }>) {
  return (
    <section aria-labelledby={id} className={`${card} flex flex-col gap-3`}>
      <h2 id={id} className="text-lead">
        {title}
      </h2>
      {children}
    </section>
  );
}

/**
 * The in-app "About" (task G1.2), signed in or not: the build, the legal pages, the attributions the datasets'
 * licences ask for (the full list with licences is the public site's data-sources page) and the software licences.
 */
function AboutPage() {
  const build = buildCommit(import.meta.env.VITE_ENDUVA_COMMIT);
  return (
    <div className="flex max-w-prose flex-col gap-4">
      <div>
        <h1 id="about-title" className={pageTitle}>
          {m.about_title()}
        </h1>
        <p className={pageLead}>{m.about_lead()}</p>
      </div>
      <Section id="about-version" title={m.about_version()}>
        <p id="about-build" className="text-body-md">
          {build ? (
            <a href={build.url} className={link}>
              {build.short}
            </a>
          ) : (
            m.about_version_dev()
          )}
        </p>
      </Section>
      <Section id="about-legal" title={m.about_legal_title()}>
        <ul className="flex flex-col gap-2">
          {legalPages.map(({ page, label }) => (
            <li key={page}>
              <a href={sitePageUrl(page)} className={link}>
                {label()}
              </a>
            </li>
          ))}
        </ul>
      </Section>
      <Section id="about-sources" title={m.about_sources_title()}>
        <p className="text-body-md text-muted">{m.about_sources_text()}</p>
        <p className="text-small text-muted">
          {m.about_maps()}{' '}
          <a href="https://www.openstreetmap.org/copyright" className="underline">
            © OpenMapTiles © OpenStreetMap contributors
          </a>
        </p>
        {/* The food datasets' attributions, as next to search results; it ends with the data-sources page link. */}
        <Attributions attributions={Object.values(FOOD_ATTRIBUTIONS)} />
        <p className="text-body-md text-muted">{m.about_integrations()}</p>
      </Section>
      <Section id="about-software" title={m.about_software_title()}>
        <p className="text-body-md text-muted">{m.about_software_text()}</p>
        <ul className="flex flex-col gap-2">
          <li>
            <a href="/licenses/NOTICE.txt" className={link}>
              {m.about_notices()}
            </a>
          </li>
          <li>
            <a href={sourceRepository} className={link}>
              {m.about_source_code()}
            </a>
          </li>
        </ul>
      </Section>
    </div>
  );
}
