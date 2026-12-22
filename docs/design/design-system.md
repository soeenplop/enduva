# Enduva design system: Nordic Fjord

Based on the owner's Stitch design "Enduva Nordic" (2026-11-29). The exported screens and provenance
are in [`stitch/`](stitch/README.md). This file describes the system in our own terms. Stitch uses Material 3 role
names (`surface-container-low`, `on-surface-variant`, …), and the table below maps them to our token names.

Status: this is Enduva's only design system, in light and dark (owner decision, 2026-11-29). It replaces concept
B "Daybreak". `@enduva/ui/tokens` holds its values for every app: the landing page is built on it, and the web,
iOS and watchOS apps use its colors and adopt its layouts step by step (see [Rollout](#rollout-per-app)).

## Character

Nordic Fjord V2 pairs pine green with light mineral surfaces and warm copper accents. The daily
overview leads with today's training, followed by weekly form, nutrition and recent activities. A calorie ring
supplements the numeric total only when a positive target exists. Movement respects reduced-motion settings.

**Route thumbnails.** Today and Training request the authenticated, read-only share preview only for visible
outdoor activities. Each surviving segment is drawn separately, with a white casing and an orange line.
Never use the raw detail route as a fallback. The web uses the first-party tile proxy and a projected SVG
fallback. iOS uses non-interactive Apple Maps. Without a usable route, retain a sport photo or glyph.
Photos are Enduva's own landing assets (see `apps/landing/public/licenses/Photography.txt`).

- **Tone:** calm, factual and second person ("du" in German). No hype, no medical claims and no social
  noise. Sample numbers use German formatting in German (`14,2 km`, `2.850 kcal`).
- **Imagery:** natural-light outdoor endurance scenes (alpine trail, mountain road) and a calm, minimal home gym.
  No people posing at the camera, no gym-bro aesthetics. Crop images to the available space and keep text legible with a dark gradient.
- **Icons:** Material Symbols Outlined (Apache-2.0), 24 px grid, filled only for the active nav item. Shipped
  apps inline the few they need as SVG, or use SF Symbols on Apple.

## Color

The amber `accent` (#E07A2F) has 3.0:1 contrast on white, so it is for graphics only (bars, dots, icons ≥ 24 px)
and never for text. Amber text uses `secondary`. Contrast is WCAG 2 against the page background.

| Token | Stitch role | Light | Dark | Use |
| --- | --- | --- | --- | --- |
| `background` | `background` / `surface` | `#F1F5F3` | `#091817` | Page |
| `surface` | `surface-container-lowest` (light) / `surface-container` (dark) | `#FFFFFF` | `#122522` | Cards, inputs |
| `surfaceMuted` | `surface-container-low` | `#EDF4F1` | `#172E2C` | Bands, nested panels, sidebar, footer |
| `surfaceStrong` | `surface-container-high` | `#E3EDE8` | `#28433D` | Progress tracks, hover |
| `text` | `on-surface` | `#112F30` | `#EFF8F4` | Body text |
| `muted` | `on-surface-variant` | `#496360` | `#B1C9C4` | Secondary text, labels |
| `primary` | `primary` | `#09594F` | `#8DDCCC` | Primary buttons, links, endurance |
| `onPrimary` | `on-primary` | `#FFFFFF` | `#092D27` | Text on primary |
| `primaryContainer` | `primary-container` | `#103E39` | `#103E39` | Hover of primary, success badge |
| `onPrimaryContainer` | `on-primary-container` | `#FFFFFF` | `#FFFFFF` | Text on it |
| `secondary` | `secondary` | `#984800` | `#FFB689` | Strength, amber text |
| `onSecondary` | `on-secondary` | `#FFFFFF` | `#512300` | Text on secondary |
| `accent` | `accent` | `#E07A2F` | `#E07A2F` | Graphics only |
| `border` | `outline-variant` | `#CCDCD7` | `#33504A` | Card and divider lines |
| `outline` | `outline` | `#72787E` | `#8B9198` | Strong borders, third data series |
| `success` | `success` | `#103E39` | `#8DDCCC` | Done, synced |
| `warning` | `warning` / `tertiary` | `#AF5008` | `#F0BD81` | Warnings |
| `danger` | `error` | `#BA1A1A` | `#FFB4AB` | Errors |

The Watch is dark only. It uses `surface-container-lowest` `#0B0F11` as its OLED black.

**Data colors.** Endurance = `primary`, strength = `secondary`, the third series (fat, other) = `outline`. In the
weekly strip, planned-but-missed days use `surfaceStrong`.

## Typography

There are two families, both under the SIL Open Font License and self-hosted from Fontsource: **Manrope** for
headlines and big numbers, and **Source Sans 3** for body, labels and small tabular values. Every number uses
`font-variant-numeric: tabular-nums`. (Stitch also loads Roboto Mono but never uses it, so we drop it.)

| Token | Family | Size / line | Weight | Tracking |
| --- | --- | --- | --- | --- |
| `display` | Manrope | 48 / 54 (mobile 32 / 38) | 800 | −0.02em |
| `headline-lg` | Manrope | 36 / 42 (mobile 24 / 30) | 700 | −0.015em |
| `headline-md` | Manrope | 24 / 30 | 700 | −0.01em |
| `headline-sm` | Manrope | 18 / 24 | 700 | −0.01em |
| `body-lg` | Source Sans 3 | 17 / 26 | 400 | 0 |
| `body-md` | Source Sans 3 | 15 / 22 | 400 | 0 |
| `body-sm` | Source Sans 3 | 13 / 18 | 400 | 0 |
| `label-lg` | Source Sans 3 | 14 / 20 | 600 | 0.1px |
| `label-sm` | Source Sans 3 | 12 / 16 | 600 | 0.2px. Section eyebrows are set in capitals |
| `metric-lg` | Manrope | 28 / 32 | 700 | −0.5px |
| `metric-md` | Manrope | 18 / 22 | 700 | −0.2px |
| `metric-sm` | Source Sans 3 | 13 / 18 | 600 | 0 |

The web uses `rem`, so 16 px = 1 rem and 17 px = 1.0625 rem. On iOS, map `body-lg` to `.body`, `headline-sm` to
`.headline` and `metric-lg` to `.title` with a custom font. Sizes follow Dynamic Type.

## Spacing, radii, elevation, motion

- **Spacing** (4 px base): `xs` 4, `sm` 8, `md` 16, `lg` 24, `xl` 32, `section` 48. The page margin is 24 px on
  desktop and 16 px on mobile. The Watch uses an 8 px grid.
- **Layout:** desktop uses 12 columns with a max width of 1240 px (Stitch uses `max-w-7xl` = 1280 px). The web
  app has a 256 px sidebar.
- **Radii** (token names; Stitch's in brackets): `sm` 4 (badges, progress segments), `md` 8 [`DEFAULT`] (buttons,
  inputs, nav items), `lg` 19 (cards), `xl` 24 (Watch bezel), `pill` [`full`] (dots, progress bars,
  avatars, primary and secondary actions).
- **Elevation:** use a soft shadow on overview cards. Use tonal layers (`background` → `surfaceMuted` → `surface`) plus a 1 px `border`.
  Sticky headers get a bottom border, not a shadow.
- **Motion:** state changes take 100 ms ease-out, and surfaces enter in 220 ms with `cubic-bezier(0.2, 0, 0, 1)`
  and exit in 150 ms. No decorative loops. Respect `prefers-reduced-motion`.

## Components

- **Buttons:** pill-shaped primary and secondary actions, `label-lg`, padding 8 × 16 (24 for hero CTAs).
  - *Primary:* `primary` fill, `onPrimary` text, `primaryContainer` on hover.
  - *Secondary:* `surface` fill with a 1 px `border`, and `surfaceMuted` on hover.
  - *Icon:* 36 px square with the secondary style.
  - Optional leading icon at body size.
- **Cards:** `surface` with a 1 px `border`, 19 px radius, a soft shadow and 16–24 px padding.
  - *Action card:* an eyebrow (`label-sm`, in the pillar color), title (`headline-sm`), metric row (`metric-lg`
    with `metric-sm` beside it) and a footer split off by a top border, which holds meta text and a small button
    or badge.
  - *Image card:* a 192 px cover image above a bottom border, then the body.
- **Stat tile:** `label-sm` muted label on top and a `metric-*` value below. In a row, tiles are divided by 1 px
  left borders.
- **Badge:** 4 px radius, `label-sm`, 4 × 8 padding. *Success* is `primaryContainer` / `onPrimaryContainer`. A
  *dot* badge is an 8 px circle with an `aria-label`.
- **Progress:** an 8 px `full`-radius track in `surfaceStrong` and a fill in the series color. The macro trio uses
  three equal columns of label, value and bar.
- **Weekly strip:** 7 equal segments, 6–8 px high with a 4 px radius and 4 px gaps. A done day is `primary`, a
  strength day `secondary`, and an open day `surfaceStrong`.
- **Navigation:**
  - *Landing:* a sticky 64 px top bar with the logo, text links and the CTA on the right.
  - *Web app:* a left sidebar in `surfaceMuted`. Items are 8 px-radius rows, and the active item is a `surface`
    chip with a border and `primary` text and icon. The profile sits at the bottom.
  - *iPhone:* a large title with a date eyebrow and a 4-tab bar (Today, Training, Nutrition, Profile).
- **Tables:** `label-sm` muted headers, `label-lg` first column, `metric-sm` values, 1 px row dividers and no
  zebra stripes.
- **Inputs** (not in the screens; derived): `surface` fill, 1 px `border`, 8 px radius, `primary` 2 px focus
  ring, `body-md`.
- **Charts** (not in the screens; derived): flat lines and bars in the data colors on `surface`, 1 px `border`
  grid lines, `label-sm` axes, no gradients or 3D, tabular numbers in tooltips.

## Compared with the retired concept B "Daybreak"

| | Daybreak (retired) | Nordic Fjord V2 |
| --- | --- | --- |
| Mood | Warm: peach, terracotta, linen | Mineral gray, pine green, copper |
| Primary action | Terracotta `#A93420` pill buttons | Pine green `#09594F` pill buttons |
| Background | Linen `#FFF6EB` / espresso `#291D1A` | Mineral `#F1F5F3` / deep green `#091817` |
| Body font | Manrope | Source Sans 3 (Manrope stays for headings and numbers) |
| Shapes | Pills, 16 px cards | Pill buttons, 19 px cards, 4 px badges |
| Depth | Inset 1 px ring | Soft shadow and 1 px outline |

**Logo: the Stitch mark (owner request, 2026-11-29).** Stitch draws a white Material Symbols "bolt" in a
32 px fjord-blue square with an 8 px radius, next to the "Enduva" wordmark in Manrope 700. The owner asked to adopt
it, so the landing header uses it (`apps/landing/src/components/BrandMark.tsx`, in `primary` / `onPrimary`, also
in dark mode). The web and Apple apps use the same mark, and the app icon, favicon, touch icon and OG image in
[`assets/brand/final/`](../../assets/brand/final/README.md) use the same outlined bolt on `primary` (owner
decision, 2026-12-13, #613: one icon everywhere). Only the tab icons (16 px) draw it slightly larger with a thicker
line so it stays legible. The bolt is a stock glyph (Apache-2.0) that other products use
too; its licence notice ships under `/licenses/` on the web and in both Apple apps (iPhone: Profile → Open-source licences; Watch: below the name).
A custom drawing can replace it later without changing the layout.

**Tokens:** `packages/ui/src/tokens.ts` holds the system (the names in the color table above), as CSS variables
`--enduva-*` in `@enduva/ui/tokens.css` and as the generated Xcode color sets in `apps/apple`. The type scale uses
the names of the typography table (`--enduva-type-body-lg`, …); the web maps its Tailwind sizes onto them. The
system tint (`AccentColor`) on iOS and watchOS is `primary`, because the amber `accent` is for graphics only.

## Rollout per app

### Landing page (done)

Implements the Stitch landing almost 1:1 with real copy. The changes from the design are listed in the landing PR
and in [`apps/landing/README.md`](../../apps/landing/README.md#design).

### Web app (`apps/web`)

Today: sign-in, sign-up, onboarding, profile (with consent, data export and account deletion), status and the
"Today" dashboard as an empty state.

- **Done:**
  - Fjord colors, Manrope headings and Source Sans 3 text (self-hosted, OFL notices under `/licenses/`), the
    primary focus ring, the Stitch mark, favicon and touch icon.
  - The 64 px top bar (brand, main nav, language switch, sign-out) and, when signed in, the left sidebar in
    `surfaceMuted`: Today, Profile and the profile's sections (consent, data export, account deletion). On narrow
    screens the sidebar becomes a band above the page.
  - Cards, pill buttons (`primaryContainer` on hover) and inputs per the specs; the profile and onboarding forms and
    the consent cards sit in `surface` cards.
  - "Today": one card per pillar (endurance, strength, nutrition) that says what will appear there, with a "Not
    available yet" badge, plus a card linking to the profile. No sample numbers.
  - Sign-in, sign-up and confirm pages only pick up the shared styles (Sign in with Apple, 0.14, works on them).
- **Later, with features:**
  - Sidebar items Endurance, Strength, Nutrition and Week as their pages arrive.
  - The real "Today" content: the form card (training load, 1.12c), action cards for planned and done sessions,
    the macro trio (Phase 3) and the recent-sessions table (activity list, Phase 1).
  - "Send to Watch" waits for training plans (Phase 4).

### iPhone app (`apps/apple/Enduva`)

Today: sign-in (Turnstile, Google, Apple), the tab bar with Today, onboarding, profile, consent settings and the
licences screen.

- **Done:**
  - Fjord color sets (generated from the tokens), `.tint` and `AccentColor` = `primary`, 8 pt button shapes.
  - The Stitch mark (`BrandMark`) and the app icon.
  - Manrope Bold and ExtraBold (static latin instances, `EnduvaKit/Fonts`, OFL text in `EnduvaKit/Licenses` so both
    apps carry it) for navigation titles, the sign-in title and consent titles; body text stays in the system font
    for native lists and Dynamic Type.
  - Lists and forms as `surface` cards on `background`, Fjord inputs on sign-in.
  - The 4-tab bar (Today, Training, Nutrition, Profile). Training and Nutrition say what is coming; no sample data.
  - Today after the Stitch "iPhone App" screen: the date and ISO week header with the initials avatar (no photos),
    then the form, endurance, strength and nutrition cards, each with an honest "coming soon" text until its
    feature exists. Shared pieces (`FjordCard`, `Eyebrow`, `IconTile`, `StatusBadge`, `InitialsAvatar`) are in
    `FjordComponents.swift`.
  - Onboarding after the Stitch "iPhone · Onboarding · Einwilligungen & Health" screen: a step bar and one step per
    page with an icon, title, card, note and full-width buttons. The health-data consent stays the first step
    (height is health data), so the order is Health data → Profile → AI; the Apple Health step joins after the
    health-data consent once HealthKit import exists (task 1.3a). The two AI consents stay two decisions.
  - Profile and settings as cards after the web settings screen: initials header, the profile, devices (Apple
    Health and Watch honestly "not connected" / "coming soon"), consents with their date and one-tap withdrawal,
    data export (a link to the web app, which builds the ZIP), About with the website's data sources (G1.2) and the
    licences, sign-out and a danger card for account deletion.
- **Later, with features:**
  - Today: the form value and weekly strip (training load), the next session with "Start" (planning plus the Watch
    hand-off; Enduva doesn't record GPS itself), the "+" button, the strength session and the macro trio.

### Watch app (`apps/apple/EnduvaWatch`)

Today: the home glance stack and the licences.

- **Done:** dark-only Fjord palette (`preferredColorScheme(.dark)`, so `Palette` gives `#A1CCED` primary and
  the dark text colors), `AccentColor` = Fjord `primary`, the bolt mark and app icon, and the name in Manrope. The
  OLED black `#0B0F11` is close to the system black, so the Watch keeps the system background.
  - The glance stack after the Stitch "Apple Watch" screen: the status line, the form and week tile (a dash until
    there is data) and the next-session card, which says nothing is planned yet.
- **Later, with features:**
  - The values in the glance stack, the next session's full-width "Start" button and the two small tiles (carbs,
    strength).
  - Standalone strength logging (Phase 2) is the Watch's main job, so its set-logging screens should follow the
    action-card pattern: eyebrow, big metric, one primary button.
