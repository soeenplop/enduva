# Enduva Nordic mark

![The mark in Default, Dark and Mono](appearances.png)

The Stitch "Enduva Nordic" mark ([design system](../../../docs/design/design-system.md)): a bolt on fjord blue. The
icons use the filled Material Symbols `bolt` (the outer outline of the outlined glyph that the in-app `BrandMark`
draws), because it stays legible at 16 px. Material Symbols is © Google LLC under the Apache License 2.0. The web
apps serve the notice under `/licenses/`, and the iPhone and Watch apps ship it in EnduvaKit (`Licenses/`) and show it under Open-source licences.

The bolt sits on the 1024 grid at `M400 792 428 596H288L540 232H596L568 456H736L456 792Z`: 448 × 560, centred.

## Apple app icon

`apps/apple/Enduva/AppIcon.icon` and `apps/apple/EnduvaWatch/AppIcon.icon` are Icon Composer documents with one
foreground layer, `bolt.svg`, copied from `ios/light/` and `watchos/`. `apps/apple/scripts/lint.sh assets` checks
that the copies match. The canvas fill and the per-appearance layer fills are set in each `icon.json`:

| Appearance | Canvas | Bolt |
| --- | --- | --- |
| Default | #00324B (`primary`) | #FFFFFF (`onPrimary`) |
| Dark | #101416 (dark `background`) | #A1CCED (dark `primary`) |
| Mono (tinted) | #202020 | #EEEEEE |

The SVGs in `ios/<appearance>/` are color references with the same values. watchOS uses the Default appearance on a
1088 × 1088 canvas (`watchos/`, 32 px added on each edge of the iOS grid); check the circular mask in Composer.

## Web

Run `pnpm install --frozen-lockfile` and `node tools/render-brand.mjs` from the repository root. The pinned resvg
WebAssembly renderer produces the PNGs, the ICO (16 and 32 px) and `appearances.png` from the layers, and `og.png`
from `web/og.svg`. The OG wordmark is "Enduva" in Manrope 700 (SIL Open Font License 1.1), converted to outlines so
rendering needs no font. The landing page serves all files in `web/`; the web app serves the favicon and the touch
icon.
