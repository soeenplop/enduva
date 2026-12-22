import { describe, expect, it } from 'vitest';
import { pagePaths } from '../site.mjs';
import { help } from '../src/help/content';
import type { HelpBlock, HelpDoc, Inline } from '../src/help/types';
import { locales } from '../src/paraglide/runtime.js';

/** The shape of a block, so the translations can be compared without their wording. */
function shape(block: HelpBlock): string {
  if (typeof block === 'string') return 'p';
  if ('p' in block) return `p(${block.p.map(inlineShape).join()})`;
  if ('h3' in block) return 'h3';
  if ('question' in block) return `faq(${block.answer.map(inlineShape).join()})`;
  return `list(${block.list.map((item) => (typeof item === 'string' ? 'li' : item.map(inlineShape).join())).join()})`;
}

function inlineShape(part: Inline): string {
  if (typeof part === 'string') return 'text';
  return 'page' in part ? `page:${part.page}` : `href:${part.href}`;
}

const outline = (doc: HelpDoc) =>
  doc.sections.map((section) => `${section.id}: ${section.blocks.map(shape).join(' ')}`);

const links = (doc: HelpDoc): Exclude<Inline, string>[] =>
  doc.sections
    .flatMap((section) =>
      section.blocks.flatMap((block): Inline[] => {
        if (typeof block === 'string' || 'h3' in block) return [];
        if ('p' in block) return [...block.p];
        if ('question' in block) return [...block.answer];
        return block.list.flatMap((item) => (typeof item === 'string' ? [] : [...item]));
      }),
    )
    .filter((part): part is Exclude<Inline, string> => typeof part !== 'string');

describe('help pages (5.5)', () => {
  it('has the same sections, blocks and links in every locale', () => {
    const [first, ...rest] = locales.map((locale) => outline(help[locale]));
    for (const other of rest) expect(other).toEqual(first);
  });

  it('has unique section ids', () => {
    const ids = help.de.sections.map((section) => section.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('covers getting started, training, nutrition, AI, privacy and the FAQ', () => {
    expect(help.en.sections.map((section) => section.id)).toEqual([
      'getting-started',
      'training',
      'nutrition',
      'ai',
      'privacy',
      'faq',
    ]);
  });

  it('links only pages this site prerenders and the web app over HTTPS', () => {
    for (const locale of locales)
      for (const link of links(help[locale])) {
        if ('page' in link) expect(pagePaths).toContain(link.page);
        else expect(link.href).toMatch(/^https:\/\/app\.enduva\.de(\/|$)/);
      }
  });

  it('links the privacy policy and the AI disclaimer instead of restating them', () => {
    for (const locale of locales) {
      const pages = links(help[locale]).flatMap((link) => ('page' in link ? [link.page] : []));
      expect(pages).toEqual(expect.arrayContaining(['/privacy/', '/disclaimer/']));
    }
  });
});
