import { Link } from '@tanstack/react-router';
import { help } from '../help/content';
import type { HelpBlock, Inline } from '../help/types';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';

function InlineText({ parts }: Readonly<{ parts: readonly Inline[] }>) {
  return parts.map((part, index) => {
    // The parts are static text and never reorder.
    // oxlint-disable-next-line react/no-array-index-key
    if (typeof part === 'string') return <span key={index}>{part}</span>;
    return 'page' in part ? (
      <Link key={part.page} to={part.page}>
        {part.text}
      </Link>
    ) : (
      <a key={part.href} href={part.href}>
        {part.text}
      </a>
    );
  });
}

function BlockView({ block }: Readonly<{ block: HelpBlock }>) {
  if (typeof block === 'string') return <p>{block}</p>;
  if ('p' in block)
    return (
      <p>
        <InlineText parts={block.p} />
      </p>
    );
  if ('h3' in block) return <h3>{block.h3}</h3>;
  if ('question' in block)
    return (
      <details className="help-faq">
        <summary>{block.question}</summary>
        <p>
          <InlineText parts={block.answer} />
        </p>
      </details>
    );
  return (
    <ul>
      {block.list.map((item) => (
        <li key={typeof item === 'string' ? item : JSON.stringify(item)}>
          {typeof item === 'string' ? item : <InlineText parts={item} />}
        </li>
      ))}
    </ul>
  );
}

/**
 * The help page (task 5.5): the title, a table of contents and one section per topic, from `src/help/content.ts`. It
 * shares the legal pages' reading layout but not their section switcher: help is product copy, not a legal text.
 */
export function HelpPage() {
  const doc = help[getLocale()];
  return (
    <article className="container legal">
      <header className="legal-head">
        <h1>{m.page_help()}</h1>
        <p className="legal-lead">{doc.lead}</p>
      </header>
      <div className="legal-doc card">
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
            {section.blocks.map((block, index) => (
              // The blocks are static text and never reorder.
              // oxlint-disable-next-line react/no-array-index-key
              <BlockView key={index} block={block} />
            ))}
          </section>
        ))}
      </div>
    </article>
  );
}
