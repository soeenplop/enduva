// The content model of the help pages (task 5.5). The texts live in `content.ts` with a German and an English version
// (`Record<Locale, HelpDoc>`); `HelpPage` renders them. Unlike the legal texts they are ordinary product copy, so the
// lead or an implementer may change them whenever the product changes.

import type { Locale } from '../paraglide/runtime.js';

/** A page of this site that help text may link to; `<Link>` adds the locale prefix. */
export type SitePagePath = '/privacy/' | '/disclaimer/' | '/data-sources/' | '/contact/';

/** A link inside a paragraph: to a page of this site, or to an absolute URL (the web app). */
export type HelpLink = { text: string; page: SitePagePath } | { text: string; href: string };

/** Paragraph text: plain strings and links, joined without extra spaces. */
export type Inline = string | HelpLink;

/** One block of a section: a paragraph, a sub-heading, a bullet list or a question with its answer (FAQ). */
export type HelpBlock =
  | string
  | { p: readonly Inline[] }
  | { h3: string }
  | { list: readonly (string | readonly Inline[])[] }
  | { question: string; answer: readonly Inline[] };

export interface HelpSection {
  /** The fragment of the section's heading (`#nutrition`); the same in every locale. */
  id: string;
  title: string;
  blocks: readonly HelpBlock[];
}

export interface HelpDoc {
  lead: string;
  description: string;
  sections: readonly HelpSection[];
}

export type HelpTexts = Readonly<Record<Locale, HelpDoc>>;
