import { getLocale } from '../paraglide/runtime.js';

/** The public site (apps/landing/site.mjs → `siteOrigin`), which hosts the legal and data-sources pages. */
const siteOrigin = 'https://enduva.de';

/** The pages of the public site that the in-app "About" (task G1.2) links to. */
export type SitePage = 'data-sources' | 'privacy' | 'imprint' | 'terms' | 'disclaimer';

/** A page of the public site in the given language (the page's by default). */
export const sitePageUrl = (page: SitePage, locale: string = getLocale()) => `${siteOrigin}/${locale}/${page}/`;

/** The data-sources page: every dataset and service with its licence and attribution. */
export const dataSourcesUrl = () => sitePageUrl('data-sources');

export const sourceRepository = 'https://github.com/soeenplop/enduva';

/**
 * The build a commit SHA names (`VITE_ENDUVA_COMMIT`, set by the image build), as its short form and its commit on
 * GitHub; `null` for anything else, e.g. a local build without it.
 */
export function buildCommit(sha: unknown): { short: string; url: string } | null {
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) return null;
  return { short: sha.slice(0, 7), url: `${sourceRepository}/commit/${sha}` };
}
