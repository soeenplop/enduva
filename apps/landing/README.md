# @enduva/landing

The landing page at `https://enduva.de` (T4): TanStack Start, prerendered to static HTML, no server at run time. Stack and pitfalls: [ADR-0001](../../docs/adr/0001-typescript-7-toolchain.md).

## URLs

Every page exists once per locale, always with a prefix: `/de/…` and `/en/…`, each with its own `<html lang>`, canonical URL and `hreflang` alternates (`x-default` is `/` for the home page and the English page otherwise). [`site.mjs`](site.mjs) lists the pages, and the prerender config renders exactly those URLs. `/` is a static language picker that links to both and redirects by `navigator.languages`. There are no unprefixed duplicates.

## Commands

Run them through Turbo from the repository root (`pnpm turbo build typecheck lint test`), which runs `generate` first. In this directory:

| Script | What it does |
| --- | --- |
| `pnpm generate` | Compiles the Paraglide messages (`src/paraglide/`) and the route tree (`src/routeTree.gen.ts`, with Start's footer from `tsr.config.json`) for `tsc`. Both are git-ignored |
| `pnpm build` | [`scripts/build.mjs`](scripts/build.mjs): `vite build` with prerendering, the route-tree and Paraglide identity check, then the picker at `/`, `sitemap.xml`, `robots.txt`, the manifest and the brand files from `assets/brand/final/web`, then [`scripts/check-static.mjs`](scripts/check-static.mjs) on `dist/client` |
| `pnpm dev` | Vite dev server. The brand files, `/` and the sitemap only exist in the build |
| `pnpm test` | Vitest |
| `pnpm test:e2e` | [`e2e/reflow.test.ts`](e2e/reflow.test.ts): no horizontal overflow at 320 CSS px (WCAG 1.4.10) on `/` and every prerendered page, light and dark, with and without JS, in Chromium via `playwright-core` (setup: [`apps/web/README.md`](../web/README.md#e2e)). Serves `dist/client` like a static file server |

`dist/client` is the whole site. Serve it with any static file server that maps `/de/` to `/de/index.html`.

### Identity check

`tsc` checks the route tree and Paraglide output that `pnpm generate` wrote. The build hashes both before and after `vite build` and fails if Start's or Paraglide's Vite plugin wrote anything different, so `tsc` can't pass on a different app than the one we ship. Keep `tsr.config.json`'s footer in sync with Start (it changes once a `src/start.ts` exists) and keep [`paraglide.options.mjs`](paraglide.options.mjs) the only place for compiler options.

### Negative tests

Each `negative/*.tsx` starts with `// @expect TS<code> at <line>:<col>` and must fail `tsc` with exactly that one diagnostic: a wrong component prop, a `Link` to a route that doesn't exist, a misspelled Paraglide message and a search param the route doesn't declare. The root runner [`tools/negative-tests.mjs`](../../tools/negative-tests.mjs) finds them on its own (`pnpm test:negative` from the repository root, which runs `generate` first).

## Messages

`messages/{de,en}.json`, compiled by Paraglide JS. They live in the app, not in `@enduva/i18n`, because the landing copy is used nowhere else and the landing build stays self-contained; the locales must match `@enduva/i18n` (unit test). The plugin is pinned in `devDependencies` and loaded from `node_modules`; a missing plugin only warns and yields empty messages, which the tests and the static check catch. Every key must exist in both catalogs.

## Design

"Nordic Fjord" from the owner's Stitch design ([`docs/design/design-system.md`](../../docs/design/design-system.md), export in [`docs/design/stitch/`](../../docs/design/stitch/README.md)): colors, spacing and type come from `@enduva/ui/tokens.css`, which follows the system's light/dark setting. Manrope (headings, numbers) and Source Sans 3 (text) are self-hosted from Fontsource (SIL OFL). Icons are inlined Material Symbols (Apache-2.0, [`Icon.tsx`](src/components/Icon.tsx)). The page makes no third-party requests.

Layout, sections and copy structure follow the Stitch screen "Enduva Nordic — Landing Page" (export 2026-11-30, [`landing.html`](../../docs/design/stitch/landing.html)): header with section links, segmented language switch and a primary button; hero with facts and the example card; a four-card tour (endurance, strength, nutrition, AI coach); platforms; FAQ; footer with the legal and data-source links. Differences, each with its reason:

- **Calls to action:** Stitch's "TestFlight & Web", "iOS TestFlight anfragen", "Web-App ansehen" and "Anmelden" point to things that are not open yet (sign-up is locked until G1, TestFlight is internal). The header button and the hero's secondary button link to GitHub, the hero's primary button jumps to the tour. Task 5.1 swaps in TestFlight/App Store and web-app links.
- **Status:** the hero keeps the "In development" badge, and a fourth FAQ entry ("Can I use Enduva yet?") replaces the removed "Coming soon" panel, so the page never implies the app is available.
- **Copy:** real scope from [01-product-scope.md](../../docs/plan/01-product-scope.md): iOS/watchOS 27 instead of "iOS 18+ / watchOS 11+"; "Workouts arrive on their own" instead of "real-time sync"; "Your call / separate consents" instead of "DSGVO-klar" (no compliance claim before G1); the first FAQ names no competitor; the AI coach card says the feature is optional with its own consent. Sample numbers stay labelled as examples.
- **Language switch** stays visible at every width (Stitch hides it below 640 px). The header button is hidden below 640 px because the hero repeats it, so the header fits at 320 px.
- **Footer:** keeps the ELv2 licence note and links each legal page separately (Stitch merges "Impressum & AGB"), plus the help page.

## Help

`/de/help/` and `/en/help/` (task 5.5) explain how to use Enduva as it is built today. The text lives in [`src/help/content.ts`](src/help/content.ts), German and English with the same sections and block shapes (`test/help.test.ts`), and links the legal pages instead of restating them. Update it together with the feature it describes. The header and footer link it on every page (checked by `scripts/check-static.mjs`); the web app links it from its navigation and profile, the iPhone app from Profile → About Enduva, always in the app's language.
- **Icon:** Stitch's `auto_awesome` is not in the pinned Material Symbols release, so the AI card uses `wand_stars`.
- **Dark mode** follows the system; Stitch only drew light.

The landing photographs were generated with OpenAI image generation for Enduva on 2026-11-30; owned by binda UG (haftungsbeschränkt). The page serves 512 px and 1024 px WebP images with JPEG fallbacks.

## Lighthouse

Not part of CI. To check the static build locally, serve `dist/client` and run the pinned Lighthouse with `npx`, which installs it into npm's cache and never into our lockfile (13.6.0 has no `typescript` dependency and bundles no compiler code):

```sh
python3 -m http.server 4173 --bind 127.0.0.1 --directory dist/client
npx --yes lighthouse@13.6.0 http://127.0.0.1:4173/de/ --only-categories=performance,accessibility,best-practices,seo
```
