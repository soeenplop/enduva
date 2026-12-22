import { describe, expect, it } from 'vitest';
import { buildCommit, sitePageUrl } from '../src/about/links';

describe('in-app About (G1.2) and help (5.5) links', () => {
  it.each([
    ['privacy', 'de', 'https://enduva.de/de/privacy/'],
    ['imprint', 'en', 'https://enduva.de/en/imprint/'],
    ['data-sources', 'de', 'https://enduva.de/de/data-sources/'],
    ['help', 'en', 'https://enduva.de/en/help/'],
    ['help', 'de', 'https://enduva.de/de/help/'],
  ] as const)('links the public %s page in %s', (page, locale, url) => {
    expect(sitePageUrl(page, locale)).toBe(url);
  });

  it('shows a full commit SHA as its short form with a link to the commit', () => {
    const sha = '0a5e93ea0123456789abcdef0123456789abcdef';
    expect(buildCommit(sha)).toEqual({
      short: '0a5e93e',
      url: `https://github.com/soeenplop/enduva/commit/${sha}`,
    });
  });

  it.each([undefined, '', 'dev', '0a5e93e', 'G'.repeat(40), 42])('treats %j as a development build', (value) => {
    expect(buildCommit(value)).toBeNull();
  });
});
