// The content model of the legal pages (G1.1). The texts live in one module per page with a German and an English
// version (`Record<Locale, LegalDoc>`); `LegalDocPage` renders them. German is the primary version.

import type { Locale } from '../paraglide/runtime.js';

/**
 * An open item for the owner. It stays in the source next to the text it belongs to but is never rendered: the public
 * page simply omits what isn't built or decided yet. Every open item is listed in docs/legal/open-items.md.
 */
export interface Todo {
  todo: string;
}

/** A link in a fact list, e.g. a `mailto:` address or an authority's website. */
export interface FactLink {
  text: string;
  href: string;
}

export type FactValue = string | Todo | FactLink;

/** One block of a section: a paragraph, a sub-heading, a bullet list, a fact list or an open item (not rendered). */
export type Block =
  | string
  | { h3: string }
  | { list: readonly (string | Todo)[] }
  | { facts: readonly (readonly [label: string, value: FactValue])[] }
  | Todo;

export interface LegalSection {
  /** The fragment of the section's heading (`#controller`); the same in every locale. */
  id: string;
  title: string;
  blocks: readonly Block[];
}

export interface LegalDoc {
  /** "As of" line: the date of the approved text. */
  asOf: string;
  lead: string;
  description: string;
  sections: readonly LegalSection[];
}

export type LegalTexts = Readonly<Record<Locale, LegalDoc>>;

export const isTodo = (value: unknown): value is Todo => typeof value === 'object' && value !== null && 'todo' in value;

/** A block as the public page shows it: no open items, also not inside lists or fact lists. */
export type VisibleBlock =
  | string
  | { h3: string }
  | { list: readonly string[] }
  | { facts: readonly (readonly [label: string, value: string | FactLink])[] };

/** The blocks of a section without its open items; a list or fact list with nothing else left is dropped. */
export function visibleBlocks(blocks: readonly Block[]): VisibleBlock[] {
  return blocks.flatMap((block): VisibleBlock[] => {
    if (isTodo(block)) return [];
    if (typeof block === 'string' || 'h3' in block) return [block];
    if ('list' in block) {
      const list = block.list.filter((item): item is string => !isTodo(item));
      return list.length > 0 ? [{ list }] : [];
    }
    const facts = block.facts.filter((fact): fact is readonly [string, string | FactLink] => !isTodo(fact[1]));
    return facts.length > 0 ? [{ facts }] : [];
  });
}
