import { createFileRoute } from '@tanstack/react-router';
import { LegalLayout } from '../components/LegalLayout';
import { m } from '../paraglide/messages.js';
import { pageHead } from '../seo';

export const Route = createFileRoute('/data-sources')({
  head: () =>
    pageHead({
      path: '/data-sources/',
      title: `${m.page_data_sources()} | Enduva`,
      description: m.ds_description(),
    }),
  component: DataSources,
});

interface ExternalLink {
  href: string;
  label: () => string;
}

interface DataSource {
  id: string;
  title: () => string;
  badge: () => string;
  body: () => string;
  /** The attribution exactly as the licence asks for it; none for a service that brings in only the user's own data. */
  attribution?: string;
  licences?: readonly ExternalLink[];
  source: ExternalLink;
  status: () => string;
  /** Share-alike (ODbL 4.6): what we change in the dataset and where the code doing it is published. */
  offer?: { label: () => string; changes: () => string; links: readonly ExternalLink[] };
}

const REPO = 'https://github.com/soeenplop/enduva/blob/main';

/**
 * Our changes to Open Food Facts data, on both ways in: the bulk importer and the live barcode lookup. Both write
 * through `catalog.off_upsert_products()`, which does the normalising.
 */
const OFF_ADAPTATION_LINKS: readonly ExternalLink[] = [
  // One migration holds both since ADR-0010's baseline; the anchors point at the tables and at catalog.off_write().
  { href: `${REPO}/db/migrations/20261214021000_baseline_catalog.sql#L50`, label: m.ds_off_offer_tables },
  { href: `${REPO}/db/migrations/20261214021000_baseline_catalog.sql#L595`, label: m.ds_off_offer_normalisation },
  { href: `${REPO}/packages/db/scripts/import-off.mjs`, label: m.ds_off_offer_importer },
  { href: `${REPO}/apps/api/src/foods/off-api.ts`, label: m.ds_off_offer_client },
  { href: `${REPO}/apps/api/src/foods/foods.controller.ts`, label: m.ds_off_offer_lookup },
];

/**
 * Every dataset and third-party asset with its licence (docs/plan/02-architecture.md, "Food data
 * pipeline"; decision P10 for maps). Add a source here before the feature that uses it ships.
 */
const sources: readonly DataSource[] = [
  {
    id: 'bls',
    title: m.ds_bls_title,
    badge: () => 'CC BY 4.0',
    body: m.ds_bls_body,
    attribution: 'Bundeslebensmittelschlüssel (BLS) 4.0, Max Rubner-Institut',
    licences: [{ href: 'https://creativecommons.org/licenses/by/4.0/', label: () => 'CC BY 4.0' }],
    source: { href: 'https://blsdb.de/', label: () => 'blsdb.de' },
    status: m.ds_bls_status,
  },
  {
    id: 'off',
    title: () => 'Open Food Facts',
    badge: () => 'ODbL 1.0',
    body: m.ds_off_body,
    attribution: '© Open Food Facts contributors',
    licences: [
      { href: 'https://opendatacommons.org/licenses/odbl/1-0/', label: m.ds_off_licence_database },
      { href: 'https://opendatacommons.org/licenses/dbcl/1-0/', label: m.ds_off_licence_contents },
    ],
    source: { href: 'https://world.openfoodfacts.org/', label: () => 'openfoodfacts.org' },
    status: m.ds_off_status,
    offer: { label: m.ds_off_offer_label, changes: m.ds_off_offer_changes, links: OFF_ADAPTATION_LINKS },
  },
  {
    id: 'maps',
    title: m.ds_maps_title,
    badge: () => 'ODbL 1.0',
    body: m.ds_maps_body,
    attribution: '© OpenMapTiles © OpenStreetMap contributors',
    licences: [{ href: 'https://www.openstreetmap.org/copyright', label: m.ds_maps_licence }],
    source: { href: 'https://openfreemap.org/', label: () => 'openfreemap.org' },
    status: m.ds_maps_status,
  },
  {
    id: 'apple-maps',
    title: m.ds_apple_maps_title,
    badge: () => 'MapKit',
    body: m.ds_apple_maps_body,
    licences: [{ href: 'https://www.apple.com/legal/internet-services/maps/', label: () => 'Apple Maps' }],
    source: { href: 'https://developer.apple.com/maps/', label: () => 'developer.apple.com/maps' },
    status: m.ds_apple_maps_status,
  },
  // Services the user connects: they bring in the user's own data, so no dataset licence applies.
  {
    id: 'apple-health',
    title: () => 'Apple Health',
    badge: m.ds_integration,
    body: m.ds_health_body,
    source: { href: 'https://www.apple.com/health/', label: () => 'apple.com/health' },
    status: m.ds_health_status,
  },
  {
    id: 'hevy',
    title: () => 'Hevy',
    badge: m.ds_integration,
    body: m.ds_hevy_body,
    source: { href: 'https://www.hevyapp.com/', label: () => 'hevyapp.com' },
    status: m.ds_hevy_status,
  },
];

function DataSources() {
  return (
    <LegalLayout path="/data-sources/" title={m.page_data_sources()} lead={m.ds_lead()}>
      <div className="legal-grid">
        {sources.map((source) => (
          <section key={source.id} className="card legal-card" aria-labelledby={`ds-${source.id}`}>
            <div className="legal-card-head">
              <h2 id={`ds-${source.id}`}>{source.title()}</h2>
              <span className="pill">{source.badge()}</span>
            </div>
            <p>{source.body()}</p>
            <dl className="legal-facts">
              {source.attribution && (
                <div>
                  <dt>{m.ds_attribution_label()}</dt>
                  <dd>{source.attribution}</dd>
                </div>
              )}
              {source.licences && (
                <div>
                  <dt>{m.ds_licence_label()}</dt>
                  <dd>
                    {source.licences.map((licence, index) => (
                      <span key={licence.href}>
                        {index > 0 ? ', ' : null}
                        <a href={licence.href}>{licence.label()}</a>
                      </span>
                    ))}
                  </dd>
                </div>
              )}
              <div>
                <dt>{m.ds_source_label()}</dt>
                <dd>
                  <a href={source.source.href}>{source.source.label()}</a>
                </dd>
              </div>
              <div>
                <dt>{m.ds_status_label()}</dt>
                <dd>{source.status()}</dd>
              </div>
              {source.offer && (
                <div>
                  <dt>{source.offer.label()}</dt>
                  <dd>
                    {source.offer.changes()}{' '}
                    {source.offer.links.map((link, index) => (
                      <span key={link.href}>
                        {index > 0 ? ', ' : null}
                        <a href={link.href}>{link.label()}</a>
                      </span>
                    ))}
                  </dd>
                </div>
              )}
            </dl>
          </section>
        ))}
        <section className="card legal-card" aria-labelledby="ds-site">
          <div className="legal-card-head">
            <h2 id="ds-site">{m.ds_site_title()}</h2>
            <span className="pill">OFL 1.1 · Apache 2.0</span>
          </div>
          <p>{m.ds_site_body()}</p>
          <dl className="legal-facts">
            <div>
              <dt>{m.ds_licence_label()}</dt>
              <dd>
                {/* Relative, so it stays on this origin: /de/data-sources/ → /licenses/. */}
                <a href="../../licenses/NOTICE.txt">{m.ds_site_notices()}</a>
              </dd>
            </div>
            <div>
              <dt>{m.ds_status_label()}</dt>
              <dd>{m.ds_site_status()}</dd>
            </div>
          </dl>
        </section>
      </div>
      <p className="legal-footnote">{m.ds_footnote()}</p>
    </LegalLayout>
  );
}
