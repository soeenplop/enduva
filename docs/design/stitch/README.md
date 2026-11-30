# Stitch reference: "Enduva Nordic" (Fjord)

A read-only copy of the owner's Google Stitch design. It is the source for
[`../design-system.md`](../design-system.md) and for every screen we build. Don't edit these files to change the
design. Change it in Stitch and export again.

| | |
| --- | --- |
| Stitch project | **Enduva Multiplatform Fitness Concept** (`projects/14853119895561009217`) |
| Design system | **Enduva Nordic — Design System** ("Nordic Fjord", `assets/canvas_node_node_9179069413466174242`) |
| Last edited in Stitch | 2026-11-30 10:29 UTC |
| Exported | 2026-11-30 through the Stitch MCP server (`list_screens`, `download_file`), all 29 screens |

The owner has one other Enduva project: **Enduva Fitness Tracker** (`projects/17384937425102722878`), with a single
"Activity Feed" mobile screen and no design system. It is older and we don't use it: a social feed is out of
scope for v1 ([01-product-scope.md](../../plan/01-product-scope.md), "Social feed" = Could).

## Screens

One file per Stitch screen. File names are the screen title in English kebab-case (the titles are German). The
four screens from the first export keep their short names. "Task" points to the roadmap
([04-roadmap.md](../../plan/04-roadmap.md)) and its issue. "Built" means the task is merged; the screen is then the
reference for polishing it.

### Overview screens

| Stitch screen | File | Device | Task / issue |
| --- | --- | --- | --- |
| Enduva Nordic — Landing Page | [`landing.html`](landing.html) | Desktop 1280 | 0.10 (built), 5.1 [#88](https://github.com/soeenplop/enduva/issues/88) |
| Enduva Nordic — Web App | [`web-app.html`](web-app.html) | Desktop 1280 | 0.9a (built, app shell); "Today" dashboard: no task yet |
| Enduva Nordic — Web App (Mobile) | [`web-app-mobile.html`](web-app-mobile.html) | Mobile 390 | 0.9a (built, app shell) |
| Enduva Nordic — Web App (Mobile Nav) | [`web-app-mobile-nav.html`](web-app-mobile-nav.html) | Mobile 390 | 0.9a (built, app shell) |
| Enduva Nordic — iPhone App | [`iphone.html`](iphone.html) | Mobile 390 | 0.11a/0.11b (built, app shell) |
| Enduva Nordic — Apple Watch | [`watch.html`](watch.html) | Watch 260 | 2.8b [#61](https://github.com/soeenplop/enduva/issues/61) |

### Public pages, account and onboarding

| Stitch screen | File | Device | Task / issue |
| --- | --- | --- | --- |
| Web · Öffentlich · Rechtliches & Datenquellen | [`web-public-legal-data-sources.html`](web-public-legal-data-sources.html) | Desktop 1280 | G1.1 [#29](https://github.com/soeenplop/enduva/issues/29), G1.2 [#30](https://github.com/soeenplop/enduva/issues/30), 5.5 [#92](https://github.com/soeenplop/enduva/issues/92) (help) |
| Web · Konto · Anmeldung & Registrierung | [`web-account-sign-in-sign-up.html`](web-account-sign-in-sign-up.html) | Desktop 1280 | 0.9b, 0.14 (built) |
| Web · Konto · Auth-Zustände (Ausstehend, Abgelaufen, Vor Freigabe) | [`web-account-auth-states.html`](web-account-auth-states.html) | Desktop 1280 | 0.9b (built), G1.0 [#28](https://github.com/soeenplop/enduva/issues/28) (sign-up lock) |
| Web · Konto · Einstellungen, Export & Löschung | [`web-account-settings-export-deletion.html`](web-account-settings-export-deletion.html) | Desktop 1280 | 0.9b, 0.13a–c (built) |
| iPhone · Onboarding · Einwilligungen & Health | [`iphone-onboarding-consents-health.html`](iphone-onboarding-consents-health.html) | Mobile 390 | 0.13a (built) |

### Endurance (phase 1)

| Stitch screen | File | Device | Task / issue |
| --- | --- | --- | --- |
| Web · Ausdauer · Aktivitätenliste & Kalender | [`web-endurance-activity-list-calendar.html`](web-endurance-activity-list-calendar.html) | Desktop 1280 | 1.5 [#42](https://github.com/soeenplop/enduva/issues/42) |
| Web · Ausdauer · Aktivitätsdetail & Belastung | [`web-endurance-activity-detail-load.html`](web-endurance-activity-detail-load.html) | Desktop 1280 | 1.6 [#43](https://github.com/soeenplop/enduva/issues/43), 1.9 [#46](https://github.com/soeenplop/enduva/issues/46), 1.11 [#48](https://github.com/soeenplop/enduva/issues/48), 1.12c [#51](https://github.com/soeenplop/enduva/issues/51), 1.13 [#52](https://github.com/soeenplop/enduva/issues/52) |
| Web · Ausdauer · FIT/GPX/TCX-Upload | [`web-endurance-file-upload.html`](web-endurance-file-upload.html) | Desktop 1280 | 1.4b [#41](https://github.com/soeenplop/enduva/issues/41) |
| iPhone · Ausdauer · Liste, Detail & Health-Import | [`iphone-endurance-list-detail-health-import.html`](iphone-endurance-list-detail-health-import.html) | Mobile 390 | 1.7 [#44](https://github.com/soeenplop/enduva/issues/44), 1.3a [#38](https://github.com/soeenplop/enduva/issues/38) |

### Strength (phase 2)

| Stitch screen | File | Device | Task / issue |
| --- | --- | --- | --- |
| Web · Kraft · Übungsbibliothek, Routinen & Verlauf | [`web-strength-library-routines-history.html`](web-strength-library-routines-history.html) | Desktop 1280 | 2.4 [#56](https://github.com/soeenplop/enduva/issues/56), 2.10 [#63](https://github.com/soeenplop/enduva/issues/63) |
| Web · Kraft · Aktives Training & Abschluss | [`web-strength-active-workout-summary.html`](web-strength-active-workout-summary.html) | Desktop 1280 | 2.5 [#57](https://github.com/soeenplop/enduva/issues/57) |
| iPhone · Kraft · Routinen, Logging & Live Activity | [`iphone-strength-routines-logging-live-activity.html`](iphone-strength-routines-logging-live-activity.html) | Mobile 390 | 2.6 [#58](https://github.com/soeenplop/enduva/issues/58), 2.7 [#59](https://github.com/soeenplop/enduva/issues/59) |
| Apple Watch · Kraft · Crown-Eingabe & Offline | [`watch-strength-crown-offline.html`](watch-strength-crown-offline.html) | Watch 260 | 2.8b [#61](https://github.com/soeenplop/enduva/issues/61), 2.9 [#62](https://github.com/soeenplop/enduva/issues/62) |

### Nutrition and body (phase 3)

| Stitch screen | File | Device | Task / issue |
| --- | --- | --- | --- |
| Web · Ernährung · Tagesjournal, Suche & KI-Erfassung | [`web-nutrition-journal-search-ai.html`](web-nutrition-journal-search-ai.html) | Desktop 1280 | 3.6 [#72](https://github.com/soeenplop/enduva/issues/72), 3.8c [#77](https://github.com/soeenplop/enduva/issues/77) |
| iPhone · Ernährung · Journal, Barcode & KI-Foto | [`iphone-nutrition-journal-barcode-ai-photo.html`](iphone-nutrition-journal-barcode-ai-photo.html) | Mobile 390 | 3.7a [#73](https://github.com/soeenplop/enduva/issues/73), 3.7b [#74](https://github.com/soeenplop/enduva/issues/74), 3.8d [#78](https://github.com/soeenplop/enduva/issues/78) |
| iPhone · Körperwerte · Gewicht, Maße & Widgets | [`iphone-body-metrics-widgets.html`](iphone-body-metrics-widgets.html) | Mobile 390 | 3.3b [#69](https://github.com/soeenplop/enduva/issues/69) (API), 3.7a [#73](https://github.com/soeenplop/enduva/issues/73) (weight), 3.10 [#80](https://github.com/soeenplop/enduva/issues/80) (widgets) |

### Plan and coach (phase 4)

| Stitch screen | File | Device | Task / issue |
| --- | --- | --- | --- |
| Web · Plan · Wochenkalender, Erstellung & Diff | [`web-plan-week-create-diff.html`](web-plan-week-create-diff.html) | Desktop 1280 | 4.3 [#83](https://github.com/soeenplop/enduva/issues/83), 4.2 [#82](https://github.com/soeenplop/enduva/issues/82), 4.5 [#85](https://github.com/soeenplop/enduva/issues/85) |
| Web · Coach · KI-Chat & Datenbezug | [`web-coach-chat-data-context.html`](web-coach-chat-data-context.html) | Desktop 1280 | 4.6 [#86](https://github.com/soeenplop/enduva/issues/86) |
| Web · Coach · Systemzustände (Einwilligung, Kontingent, Fehler) | [`web-coach-system-states.html`](web-coach-system-states.html) | Desktop 1280 | 4.6 [#86](https://github.com/soeenplop/enduva/issues/86), 1.8 [#45](https://github.com/soeenplop/enduva/issues/45) (consent and quota checks) |
| iPhone · Plan & KI-Coach | [`iphone-plan-coach.html`](iphone-plan-coach.html) | Mobile 390 | 4.3 [#83](https://github.com/soeenplop/enduva/issues/83), 4.6 [#86](https://github.com/soeenplop/enduva/issues/86) |

### Supplementary ("Ergänzend")

| Stitch screen | File | Device | Task / issue |
| --- | --- | --- | --- |
| Ergänzend · Web · Rezepte, Progression & Wochenrückblick | [`extra-web-recipes-progression-weekly-review.html`](extra-web-recipes-progression-weekly-review.html) | Desktop 1280 | 3.9 [#79](https://github.com/soeenplop/enduva/issues/79), 2.11 [#65](https://github.com/soeenplop/enduva/issues/65), 4.7 [#87](https://github.com/soeenplop/enduva/issues/87) |
| Ergänzend · Web · WorkoutKit & Aktivitätsfreigabe | [`extra-web-workoutkit-activity-sharing.html`](extra-web-workoutkit-activity-sharing.html) | Desktop 1280 | 4.4 [#84](https://github.com/soeenplop/enduva/issues/84), 1.10 [#47](https://github.com/soeenplop/enduva/issues/47) |
| Ergänzend · Web · Adminbereich (Nutzer, Kontingente, Flags) | [`extra-web-admin.html`](extra-web-admin.html) | Desktop 1280 | 5.3 [#90](https://github.com/soeenplop/enduva/issues/90) |

Where a screen contradicts the plan, the plan wins and the implementing PR records the deviation. Known examples:
the landing screen's "iOS 18+ / watchOS 11+" (we target iOS/watchOS 27), the sample "Enduva GmbH" imprint (the
legal texts are owner-only, G1.1), power data on the activity detail (out of scope for v1) and the sample user
names and e-mail addresses (fictional placeholders).

## What differs from the raw export

- Every screen inlines the same Tailwind config, which Stitch keeps as
  `design-systems/nordic-fjord/tailwind.config.js`. We store it once as [`tailwind.config.js`](tailwind.config.js),
  and each screen loads it with `<script id="tailwind-config" src="tailwind.config.js">`. The export script checked
  that all 29 inline copies are identical to that file.
- Stitch serves images from expiring `lh3.googleusercontent.com` URLs. Each `src` points to the local copy in
  `images/` instead, and `data-stitch-original-src` still names the original file. The 2026-11-30 export uses no
  images beyond the four below, so no new image files were added.
- Everything else is byte-for-byte the export, including the German placeholder copy. The design's copy is in
  German because the owner wrote the prompt in German. The real copy lives in each app's message catalogs.

The screens still load the Tailwind CDN, Google Fonts and Material Symbols when you open them. That's fine for a
local reference but not allowed in any shipped app (no third-party requests). Open a file in a browser to see the
screen; several have tabs or state switchers that show further states.

There are no screenshots in this folder: Stitch's `screenshot` field is empty for every screen, and rendered
screenshots would copy the Stitch photos into more files. The 2026-11-29 screenshots were removed because they no
longer matched the design.

## Images

All images were generated by Stitch. They are not stock photos and show no real people. Each is 512 px wide.
**Their licence is undecided:** Google's terms let users use Stitch output, but they don't grant an explicit image
licence. Treat them as placeholders. The owner should confirm their use, or replace them with photos we own, before
launch. Don't add more Stitch images to the repository.

| File | Used in | Notes |
| --- | --- | --- |
| `images/hero_runner_alpine.jpg` | Landing hero | 512 × 286. Copy used on the landing page |
| `images/feature_cycling_road.jpg` | Landing tour "Endurance" | 512 × 382. Copy used on the landing page |
| `images/feature_strength_studio.jpg` | Landing tour "Strength" | 512 × 382. Copy used on the landing page |
| `images/avatar_lukas.jpg` | App screens (sample user) | 512 × 512. Reference only, never ship it |
