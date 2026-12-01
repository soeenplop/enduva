import { describe, expect, it } from 'vitest';
import { disclaimer } from '../src/legal/disclaimer';
import { imprint } from '../src/legal/imprint';
import { privacy } from '../src/legal/privacy';
import { terms } from '../src/legal/terms';
import { isTodo, visibleBlocks, type Block, type LegalDoc } from '../src/legal/types';
import { locales } from '../src/paraglide/runtime.js';

const pages = { imprint, privacy, terms, disclaimer };

/** The shape of a block, so the translations can be compared without their wording. */
function shape(block: Block): string {
  if (typeof block === 'string') return 'p';
  if (isTodo(block)) return 'todo';
  if ('h3' in block) return 'h3';
  if ('list' in block) return `list(${block.list.map((item) => (isTodo(item) ? 'todo' : 'li')).join()})`;
  return `facts(${block.facts.map(([, value]) => (isTodo(value) ? 'todo' : typeof value === 'string' ? 'text' : 'link')).join()})`;
}

const outline = (doc: LegalDoc) =>
  doc.sections.map((section) => `${section.id}: ${section.blocks.map(shape).join(' ')}`);

describe.each(Object.entries(pages))('legal text %s', (_, texts) => {
  it('has the same sections and blocks in every locale', () => {
    const [first, ...rest] = locales.map((locale) => outline(texts[locale]));
    for (const other of rest) expect(other).toEqual(first);
  });

  it('has unique section ids', () => {
    const ids = texts.de.sections.map((section) => section.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  // Open items stay in the source but never reach the page (docs/legal/open-items.md); no section may end up empty.
  it('shows no open item and leaves every section with text', () => {
    for (const locale of locales)
      for (const section of texts[locale].sections) {
        const visible = visibleBlocks(section.blocks);
        expect(visible, section.id).not.toHaveLength(0);
        expect(JSON.stringify(visible)).not.toMatch(/"todo"|TODO/);
      }
  });
});
