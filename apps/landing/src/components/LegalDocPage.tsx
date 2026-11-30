import { isTodo, type Block, type FactValue, type LegalTexts, type Todo } from '../legal/types';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { pageHead } from '../seo';
import { LegalLayout, type LegalPath } from './LegalLayout';

/** An owner TODO, visibly marked. The label stays English in both locales: it is a note for the owner. */
function TodoText({ todo }: Readonly<Todo>) {
  return (
    <span className="todo">
      <strong>TODO (owner):</strong> {todo}
    </span>
  );
}

function Fact({ value }: Readonly<{ value: FactValue }>) {
  if (typeof value === 'string') return value;
  if (isTodo(value)) return <TodoText todo={value.todo} />;
  return <a href={value.href}>{value.text}</a>;
}

function BlockView({ block }: Readonly<{ block: Block }>) {
  if (typeof block === 'string') return <p>{block}</p>;
  if (isTodo(block))
    return (
      <p>
        <TodoText todo={block.todo} />
      </p>
    );
  if ('h3' in block) return <h3>{block.h3}</h3>;
  if ('list' in block)
    return (
      <ul>
        {block.list.map((item) => (
          <li key={typeof item === 'string' ? item : item.todo}>
            {typeof item === 'string' ? item : <TodoText todo={item.todo} />}
          </li>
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
 * A legal page from its texts (src/legal): the draft notice while the owner hasn't approved the text, a table of
 * contents (a plain list: the headings carry their own numbers) and the sections.
 */
export function LegalDocPage({ path, title, texts }: Readonly<LegalDocPageProps>) {
  const doc = texts[getLocale()];
  return (
    <LegalLayout path={path} title={title} lead={doc.lead}>
      <div className="legal-doc card">
        {doc.draft ? (
          <div className="notice" role="note">
            <p>{m.legal_draft_notice()}</p>
            <p className="notice-body">{m.legal_draft_body()}</p>
          </div>
        ) : null}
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
            {section.blocks.map((block, index) => (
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
