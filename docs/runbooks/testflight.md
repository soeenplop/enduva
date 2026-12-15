# TestFlight upload (iPhone app)

Roadmap 0.11b. The pinned upload path is the GitHub workflow
[`testflight.yml`](../../.github/workflows/testflight.yml). It runs `xcodebuild archive` with manual signing (one Apple
Distribution certificate from the secrets, App Store profiles from
[`tools/asc-profiles.mjs`](../../tools/asc-profiles.mjs), settings in
[`TestFlight-Signing.xcconfig`](../../apps/apple/Config/TestFlight-Signing.xcconfig)), then `xcodebuild -exportArchive` with
[`ExportOptions-TestFlight.plist`](../../apps/apple/Config/ExportOptions-TestFlight.plist) (`method`
`app-store-connect`, `destination` `upload`). It uses the same Xcode as CI (27.2, `xcode-27` runner). Release builds
talk to production (`apps/apple/Config/Release.xcconfig`).

| What | Value |
| --- | --- |
| App | "Enduva" in App Store Connect (Apple ID 6840650446), bundle ID `de.enduva.app`, team `4K9Y59Z87Y` |
| Testers | Internal group "Intern" with automatic distribution |
| Build number | `github.run_number` of the workflow, so each run is higher than the last. The version is `MARKETING_VERSION` (`Config/Shared.xcconfig`) |
| Encryption | `ITSAppUsesNonExemptEncryption = NO` (standard HTTPS only), so no export-compliance question per build |
| Secrets | Environment `testflight`: `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8` (the `.p8` file's content), `APPLE_DIST_CERT_P12_BASE64`, `APPLE_DIST_CERT_P12_PASSWORD` |
| Signed targets | `Enduva` (`de.enduva.app`), `EnduvaWatch` (`de.enduva.app.watchkitapp`), `EnduvaWidgets` (`de.enduva.app.widgets`) |
| Profiles | App Store profiles named `Enduva App Store CI <bundle ID>` (unique per target), created by the job when missing |
| App IDs | Registered by the owner in the portal. `de.enduva.app` needs Sign in with Apple, HealthKit and App Groups; `de.enduva.app.watchkitapp` needs HealthKit (its workout session, task 2.8b); `de.enduva.app.widgets` needs App Groups. Both App Groups capabilities have the group `group.de.enduva.app` assigned (the nutrition widgets' snapshot, task 3.10) |

## Prerequisites (once)

1. The owner has accepted Apple's App Store Connect API terms and created a **team API key** (Users and Access →
   Integrations → App Store Connect API). The key needs the **Admin** role: the job reads certificates, bundle IDs and
   their capabilities, and creates provisioning profiles. It never creates certificates or bundle IDs.
2. The owner registers every signed bundle ID as an **explicit App ID** (developer portal → Identifiers → +) and
   enables the capabilities its entitlements need (table above; for `de.enduva.app` see
   `apps/apple/Config/Enduva.entitlements`: Sign in with Apple, HealthKit, App Groups). The job checks this and fails
   naming the missing App ID or capability; it doesn't register anything itself, because an App ID without its
   capabilities yields profiles the app can't sign against. The App Group `group.de.enduva.app` is registered once
   (Identifiers → App Groups) and assigned under the App Groups capability of `de.enduva.app` and
   `de.enduva.app.widgets`. The job can only check that the capability is on, not which group is assigned: a missing
   assignment fails the archive with a profile that lacks the `com.apple.security.application-groups` entitlement.
   Changing an App ID's capabilities invalidates its profiles, so the next run creates new ones.
3. The lead creates the GitHub environment `testflight` with the secrets `ASC_KEY_ID`, `ASC_ISSUER_ID` and
   `ASC_KEY_P8`. Paste the whole `.p8` file, including the `BEGIN`/`END` lines.
4. The owner creates the Apple Distribution certificate and sets its two secrets (next section).
5. A synthetic account exists on production for the sign-in check (`tools/synthetic-accounts.mjs create <label>`,
   [Supabase bootstrap](supabase-bootstrap.md)). Sign-up is locked (G1.0), so the app can't create one.

## Distribution certificate (create or rotate)

The job signs with one **Apple Distribution** certificate stored in GitHub, so fresh runners no longer create a
Development certificate per run (that hit Apple's certificate limit). The certificate lives one year; rotate it before
it expires, or right away if the `.p12` may have leaked (revoke the old one then).

1. On a Mac: Keychain Access → Certificate Assistant → Request a Certificate From a Certificate Authority, saved to
   disk. In the developer portal: Certificates → + → **Apple Distribution**, upload the request, download the `.cer`
   and open it, so the certificate and its private key sit together in the login keychain.
2. Keychain Access → My Certificates → right-click "Apple Distribution: …" → Export → `cert.p12` with a strong export
   password. Export the one certificate only (the job refuses a `.p12` with several).
3. Set both secrets in the `testflight` environment (the job reads them only there; a repository secret of the same
   name works too, but every workflow could read it):

   ```sh
   base64 -i cert.p12 | gh secret set APPLE_DIST_CERT_P12_BASE64 --env testflight -R soeenplop/enduva
   gh secret set APPLE_DIST_CERT_P12_PASSWORD --env testflight -R soeenplop/enduva   # prompts for the password
   ```

4. Delete `cert.p12` and keep the certificate (with its key) only in the keychain or the password manager.
5. Run the workflow. The profile step sees that the existing CI profiles don't hold the new certificate, deletes them
   and creates new ones under the same names. It only deletes a profile with that exact name, type App Store and the
   target's bundle ID; if another profile (other bundle ID or type) has the name, it stops and names its ID. Then
   revoke the old certificate in the portal.

The job imports the `.p12` into a temporary keychain at a fixed path with a random password and deletes it, the
profiles and the API key at the end, also when a step failed halfway. It fails early naming any missing secret, and with a clear message if the `.p12`
won't import or isn't a distribution certificate of the team. Local builds keep automatic signing; only the job
passes `TestFlight-Signing.xcconfig`.

## Upload a build

1. GitHub → Actions → **testflight** → Run workflow, on `main` (or the branch to test).
2. The run archives, signs and uploads. Its summary names the build number. A failure in "Install the App Store
   provisioning profiles" is the API key (role), the certificate, or an App ID that is missing or lacks a capability
   (the log names it; fix it in the portal, see Prerequisites); a failure in "Archive" is usually signing (an expired
   agreement in App Store Connect); a failure
   in "Upload" is usually the build number or validation. The log names the problem.
3. Wait for processing: App Store Connect → Enduva → TestFlight. The build shows "Processing" and usually turns
   "Ready to test" within 5–30 minutes. Apple also mails the account holder.
4. The build goes to "Intern" by itself (automatic distribution). Testers get it in the TestFlight app.

## Check it

1. Install the build from TestFlight on an iPhone.
2. Sign in with the synthetic account (email + password; the Turnstile check runs above the button).
3. The profile screen shows the account's email and profile fields. Sign out returns to sign-in.

## Notes

- The key file goes to `$RUNNER_TEMP` with mode 600 and is deleted at the end of the job, also on failure.
- The workflow never passes `-allowProvisioningUpdates`, so Xcode can't create certificates or profiles. Development
  certificates left over from the old automatic-signing runs can be revoked in the portal.
- A new signed target (another extension) needs a line in `TestFlight-Signing.xcconfig` (`ENDUVA_APPSTORE_PROFILE_<target>`)
  and the same name under `provisioningProfiles` in `ExportOptions-TestFlight.plist`; the script refuses to run when
  the two differ. The owner registers its App ID with the capabilities first. If the target has entitlements, pass
  `<bundle ID>=<file>` to the profile step in `testflight.yml`, and map any new entitlement key to its capability in
  `ENTITLEMENT_CAPABILITIES` (the script refuses unmapped keys).
- To upload by hand instead: archive in Xcode (Product → Archive, scheme `Enduva`, any iOS device), then Organizer →
  Distribute App → App Store Connect → Upload. Set a build number higher than the last workflow run.
