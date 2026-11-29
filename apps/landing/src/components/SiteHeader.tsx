import { Link } from '@tanstack/react-router';
import { m } from '../paraglide/messages.js';
import { BrandMark } from './BrandMark';
import { LanguageSwitch } from './LanguageSwitch';

const sections = [
  { hash: 'pillars', label: m.nav_pillars },
  { hash: 'platforms', label: m.nav_platforms },
  { hash: 'ai', label: m.nav_ai },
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
          </ul>
        </nav>
        <LanguageSwitch />
      </div>
    </header>
  );
}
