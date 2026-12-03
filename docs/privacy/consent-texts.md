# Consent texts

> **DRAFT.** The consent texts below are drafts pending owner approval. Legal texts are owner-only decisions (W12), and
> the wording is confirmed in the legal review (G1.5) before G1.

Enduva asks for three separate decisions (task 0.13a). They are shown together on one screen (owner decision,
2026-12-03): each purpose with its own text and its own toggle, an "Allow all" button and an equally visible
"Continue with selection". Each purpose is still its own decision and its own record, written one request per purpose,
and the HealthKit OS dialog is asked for only after the health-data grant succeeded. A "Connect Apple Health" button
shows the health-data text in a confirmation first if that consent is missing. The iOS app does this; the web
onboarding follows.

| Decision | Where | Stored |
| --- | --- | --- |
| HealthKit permission | iOS system dialog, asked right after a successful health-data grant (consent screen or "Connect Apple Health") | No: OS level |
| Health-data processing, GDPR Art. 9(2)(a) | Onboarding and profile, web + iOS | `app.consents`, purpose `health_data` |
| AI processing, per feature | Onboarding (optional) and profile, web + iOS | `app.consents`, purposes `ai_nutrition`, `ai_coach` |

## Where the texts live

- **Version per purpose:** `consentVersions` in [`packages/contracts/src/consent.ts`](../../packages/contracts/src/consent.ts),
  currently `2026-11-draft` for all three. The API accepts grants of the current version only.
- **Web:** `consent_<purpose>_title` and `consent_<purpose>_text_<version>` in
  [`packages/i18n/messages`](../../packages/i18n/messages) (de + en).
- **iOS:** the same keys in the app's String Catalog (`apps/apple/Enduva/Localizable.xcstrings`).

## Changing a text

1. Add the new wording under new keys ending in the new version (web messages and the iOS String Catalog, de + en).
   Keep the old keys until no client shows them.
2. Bump the purpose's version in `consentVersions`. The web map of texts (`apps/web/src/consent/ConsentCard.tsx`) and
   the iOS one then need the new keys.
3. Existing grants of the old version stay active (follow-up: asking users to consent again after a material change).

## Records

Each grant is one row: purpose, text version, `granted_at`, `granted_source` (`web`/`ios`). A withdrawal stamps
`revoked_at` and `revoked_source` on it; granting again inserts a new row. The rows are the consent history and the
input for the privacy event log (G1.3). Withdrawing `health_data` stops all ingestion and processing of health data
(`assertHealthDataConsent`, `withHealthDataConsent` in `apps/api/src/consent`); export and deletion stay available.
