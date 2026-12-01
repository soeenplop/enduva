import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { m } from '../paraglide/messages.js';

/** The public pages that share this layout, in the order of the section switcher (as in Stitch). */
const legalPages = [
  { to: '/contact/', label: m.page_contact },
  { to: '/data-sources/', label: m.page_data_sources },
  { to: '/disclaimer/', label: m.page_disclaimer },
  { to: '/imprint/', label: m.page_imprint },
  { to: '/privacy/', label: m.page_privacy },
  { to: '/terms/', label: m.page_terms },
] as const;

export type LegalPath = (typeof legalPages)[number]['to'];

export interface LegalLayoutProps {
  path: LegalPath;
  title: string;
  lead: string;
  children: ReactNode;
}

/**
 * Layout of the Stitch screen "Web · Öffentlich · Rechtliches & Datenquellen": the hub title, a
 * segmented switcher between the pages and the page's cards. Each section is its own URL, so the
 * switcher is a list of links (`aria-current`), not an ARIA tab list.
 */
export function LegalLayout({ path, title, lead, children }: Readonly<LegalLayoutProps>) {
  return (
    <article className="container legal">
      <header className="legal-head">
        <p className="eyebrow">{m.legal_hub_title()}</p>
        <h1>{title}</h1>
        <p className="legal-lead">{lead}</p>
      </header>
      <nav className="legal-nav" aria-label={m.legal_nav_label()}>
        <ul>
          {legalPages.map((page) => (
            <li key={page.to}>
              <Link to={page.to} aria-current={page.to === path ? 'page' : undefined}>
                {page.label()}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {children}
    </article>
  );
}
