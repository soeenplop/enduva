# TestFlight upload (iPhone app)

Roadmap 0.11b. The pinned upload path is the GitHub workflow
[`testflight.yml`](../../.github/workflows/testflight.yml). It runs `xcodebuild archive` with automatic signing through
the App Store Connect API key, then `xcodebuild -exportArchive` with
[`ExportOptions-TestFlight.plist`](../../apps/apple/Config/ExportOptions-TestFlight.plist) (`method`
`app-store-connect`, `destination` `upload`). It uses the same Xcode as CI (27.2, GetMac `getmac-tahoe-rc` runner, [apple-ci.md](apple-ci.md)). Release builds
talk to production (`apps/apple/Config/Release.xcconfig`).

| What | Value |
| --- | --- |
| App | "Enduva" in App Store Connect (Apple ID 6840650446), bundle ID `de.enduva.app`, team `4K9Y59Z87Y` |
| Testers | Internal group "Intern" with automatic distribution |
| Build number | `github.run_number` of the workflow, so each run is higher than the last. The version is `MARKETING_VERSION` (`Config/Shared.xcconfig`) |
| Encryption | `ITSAppUsesNonExemptEncryption = NO` (standard HTTPS only), so no export-compliance question per build |
| Secrets | Environment `testflight`: `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8` (the `.p8` file's content) |

## Prerequisites (once)

1. The owner has accepted Apple's App Store Connect API terms and created a **team API key** (Users and Access →
   Integrations → App Store Connect API). The key needs the **Admin** role: automatic signing on a fresh runner creates
   or fetches certificates and provisioning profiles, and the export uses a cloud-managed distribution certificate.
2. The lead creates the GitHub environment `testflight` with the secrets `ASC_KEY_ID`, `ASC_ISSUER_ID` and
   `ASC_KEY_P8`. Paste the whole `.p8` file, including the `BEGIN`/`END` lines.
3. A synthetic account exists on production for the sign-in check (`tools/synthetic-accounts.mjs create <label>`,
   [Supabase bootstrap](supabase-bootstrap.md)). Sign-up is locked (G1.0), so the app can't create one.

## Upload a build

1. GitHub → Actions → **testflight** → Run workflow, on `main` (or the branch to test).
2. The run archives, signs and uploads. Its summary names the build number. A failure in "Archive" is usually signing
   (key role, an expired agreement in App Store Connect); a failure in "Upload" is usually the build number or
   validation. The log names the problem.
3. Wait for processing: App Store Connect → Enduva → TestFlight. The build shows "Processing" and usually turns
   "Ready to test" within 5–30 minutes. Apple also mails the account holder.
4. The build goes to "Intern" by itself (automatic distribution). Testers get it in the TestFlight app.

## Check it

1. Install the build from TestFlight on an iPhone.
2. Sign in with the synthetic account (email + password; the Turnstile check runs above the button).
3. The profile screen shows the account's email and profile fields. Sign out returns to sign-in.

## Notes

- The key file goes to `$RUNNER_TEMP` with mode 600 and is deleted at the end of the job, also on failure.
- Signing on a fresh runner may create a new Apple Development certificate on each run. If they pile up (Apple limits
  the number), revoke old ones in the developer portal, or switch the workflow to a stored certificate.
- To upload by hand instead: archive in Xcode (Product → Archive, scheme `Enduva`, any iOS device), then Organizer →
  Distribute App → App Store Connect → Upload. Set a build number higher than the last workflow run.
