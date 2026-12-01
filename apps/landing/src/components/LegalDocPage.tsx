import { visibleBlocks, type FactLink, type LegalTexts, type VisibleBlock } from '../legal/types';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { pageHead } from '../seo';
import { LegalLayout, type LegalPath } from './LegalLayout';

function Fact({ value }: Readonly<{ value: string | FactLink }>) {
  return typeof value === 'string' ? value : <a href={value.href}>{value.text}</a>;
}

function BlockView({ block }: Readonly<{ block: VisibleBlock }>) {
  if (typeof block === 'string') return <p>{block}</p>;
  if ('h3' in block) return <h3>{block.h3}</h3>;
  if ('list' in block)
    return (
      <ul>
        {block.list.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    );
  return (
    <dl className="legal-facts">
      {block.facts.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>
            <Fact value={value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export interface LegalDocPageProps {
  path: LegalPath;
  title: string;
  texts: LegalTexts;
}

/**
 * A legal page from its texts (src/legal): the "as of" line, a table of contents (a plain list: the headings carry
 * their own numbers) and the sections without their open items.
 */
export function LegalDocPage({ path, title, texts }: Readonly<LegalDocPageProps>) {
  const doc = texts[getLocale()];
  return (
    <LegalLayout path={path} title={title} lead={doc.lead}>
      <div className="legal-doc card">
        <p className="legal-asof">{doc.asOf}</p>
        <nav className="legal-toc" aria-label={m.legal_toc_label()}>
          <ul>
            {doc.sections.map((section) => (
              <li key={section.id}>
                <a href={`#${section.id}`}>{section.title}</a>
              </li>
            ))}
          </ul>
        </nav>
        {doc.sections.map((section) => (
          <section key={section.id} aria-labelledby={section.id}>
            <h2 id={section.id}>{section.title}</h2>
            {visibleBlocks(section.blocks).map((block, index) => (
              // The blocks are static text and never reorder.
              // oxlint-disable-next-line react/no-array-index-key
              <BlockView key={index} block={block} />
            ))}
          </section>
        ))}
      </div>
    </LegalLayout>
  );
}

/** Route options of the legal page at `path` (as in `site.mjs`): its head tags and component. */
export function legalRoute(path: LegalPath, title: () => string, texts: LegalTexts) {
  return {
    head: () => pageHead({ path, title: `${title()} | Enduva`, description: texts[getLocale()].description }),
    component: () => <LegalDocPage path={path} title={title()} texts={texts} />,
  };
}
