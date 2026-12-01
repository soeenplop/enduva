// The content model of the legal pages (G1.1). The texts live in one module per page with a German and an English
// version (`Record<Locale, LegalDoc>`); `LegalDocPage` renders them. German is the primary version.

import type { Locale } from '../paraglide/runtime.js';

/** An open question for the owner, shown on the page as a visible `TODO (owner): …` until it is resolved. */
export interface Todo {
  todo: string;
}

/** A link in a fact list, e.g. a `mailto:` address or an authority's website. */
export interface FactLink {
  text: string;
  href: string;
}

export type FactValue = string | Todo | FactLink;

/** One block of a section: a paragraph, a sub-heading, a bullet list, a fact list or an owner TODO. */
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
  /**
   * `true` while the text is a draft that the owner hasn't approved: the page then shows the draft notice. The owner
   * flips it with the approval (legal texts are owner-only decisions), and only once no TODO is left (unit test).
   */
  draft: boolean;
  /** "As of" line, e.g. the date of the draft. */
  asOf: string;
  lead: string;
  description: string;
  sections: readonly LegalSection[];
}

export type LegalTexts = Readonly<Record<Locale, LegalDoc>>;

export const isTodo = (value: unknown): value is Todo => typeof value === 'object' && value !== null && 'todo' in value;
