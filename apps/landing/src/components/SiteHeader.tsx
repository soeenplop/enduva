import { Link } from '@tanstack/react-router';
import { repositoryUrl } from '../../site.mjs';
import { m } from '../paraglide/messages.js';
import { BrandMark } from './BrandMark';
import { LanguageSwitch } from './LanguageSwitch';

const sections = [
  { hash: 'tour', label: m.nav_tour },
  { hash: 'platforms', label: m.nav_platforms },
  { hash: 'faq', label: m.nav_faq },
] as const;

export function SiteHeader() {
  return (
    <header className="site-header">
      <div className="container site-header-inner">
        <Link to="/" className="brand" aria-label={m.home_link_label()}>
          <BrandMark />
          <span className="brand-name" aria-hidden="true">
            Enduva
          </span>
        </Link>
        <nav className="site-nav" aria-label={m.nav_label()}>
          <ul>
            {sections.map((section) => (
              <li key={section.hash}>
                <Link to="/" hash={section.hash}>
                  {section.label()}
                </Link>
              </li>
            ))}
            <li>
              <Link to="/data-sources/">{m.nav_help()}</Link>
            </li>
          </ul>
        </nav>
        <div className="site-header-actions">
          <LanguageSwitch />
          <a className="button button-primary button-compact header-cta" href={repositoryUrl}>
            {m.header_cta()}
          </a>
        </div>
      </div>
    </header>
  );
}
