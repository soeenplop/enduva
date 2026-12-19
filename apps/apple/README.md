# Enduva for iPhone and Apple Watch

Swift 6, SwiftUI, iOS/watchOS 27, Xcode 27.2 ([T6](../../docs/plan/00-decisions.md), [architecture](../../docs/plan/02-architecture.md)).

| Path | What |
| --- | --- |
| `Enduva.xcodeproj` | Targets `Enduva` (iPhone), `EnduvaWatch` (watchOS, embedded in the iPhone app, runs on its own: Watch-only strength logging, see below), `EnduvaWidgets` (widget extension embedded in the iPhone app: the running workout's Live Activity and the nutrition widgets), `EnduvaTests`, `EnduvaUITests` (UI tests on the app's synthetic fixture data). Scheme `Enduva` runs `EnduvaTests`, `EnduvaUITests` and `EnduvaKitTests` on iOS, scheme `EnduvaWatch` runs `EnduvaKitTests` on watchOS |
| `Config/*.xcconfig` | Every build setting. `project.pbxproj` has none, and its folders are synchronized, so adding a file doesn't touch it |
| `EnduvaKit` | Local package shared by both apps: API environment, sign-in (`Auth/`: Supabase Auth over REST, tokens in the Keychain), design-token colors, the brand mark. Depends on `EnduvaAPIClient` |
| `EnduvaAPIClient` | The generated API client ([README](EnduvaAPIClient/README.md)) |
| `*/Localizable.xcstrings` | String Catalogs, English and German for every key |
| `*/AppIcon.icon` | Icon Composer icons from [`assets/brand/final`](../../assets/brand/final) (layers copied, `scripts/lint.sh` checks they match) |

## Build, test, lint

Open `Enduva.xcodeproj`, or from this directory:

```sh
scripts/test.sh            # iPhone tests on the simulator + Watch build; `ios` or `watchos` for one
scripts/lint.sh            # swift-format, SwiftLint, String Catalog and icon checks; `code` or `assets` for one
```

CI runs `scripts/test.sh ios` and `scripts/lint.sh assets` in the `apple` job on the owner's self-hosted Mac, or on
the `xcode-27` image for fork pull requests ([runbook](../../docs/runbooks/apple-ci.md)), and
`scripts/lint.sh code` (swift-format, SwiftLint) in the `apple-lint` job on Linux, in the official Swift image of the
same Swift version. Package versions come only from the committed
`Enduva.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved`. [`EnduvaAPIClient`](EnduvaAPIClient)
is checked and tested by the `swift-client` job on Linux. On pull requests, the three jobs run only if
the diff touches `apps/apple`, `apps/api/openapi.json`, `assets/brand/final`, the Apple color inputs in
`packages/ui` or the shared CI setup ([`tools/ci-changes.sh`](../../tools/ci-changes.sh), run by the `changes` job);
otherwise they show as skipped,
which satisfies the required checks. Every push to `main` runs them.

## TestFlight

The manually started workflow [`testflight.yml`](../../.github/workflows/testflight.yml) archives the Release
configuration (production config), signs it automatically with the App Store Connect API key and uploads it with
`xcodebuild -exportArchive` and [`Config/ExportOptions-TestFlight.plist`](Config/ExportOptions-TestFlight.plist). The
build number is the workflow's run number. Steps, secrets and the sign-in check are in the
[TestFlight runbook](../../docs/runbooks/testflight.md).

## Conventions

- **Strings:** semantic keys (`shell.tagline`) with an English and a German value. Use `Text(verbatim:)` for text that
  isn't translated, such as the app name.
- **Colors:** `Palette` in EnduvaKit. Its catalog and the apps' `AccentColor`/`LaunchBackground` are generated from
  [`packages/ui/src/tokens.ts`](../../packages/ui/src/tokens.ts) by `pnpm --filter @enduva/ui build`; change the
  tokens, not the catalogs. CI fails on stale catalogs.
- **Sign-in and API config:** `Config/Debug.xcconfig` points at the local stack (`supabase start`, the API on port
  3000, Cloudflare's Turnstile test key), `Config/Release.xcconfig` at production. The values reach the app through
  `Config/Enduva-Info.plist` (`AppConfig` in EnduvaKit); all of them are public. Set your own in the git-ignored
  `Config/Local.xcconfig`, e.g. your Mac's address to test Debug on a device. Sign-in is email + password with a
  Turnstile check in a web view, as on the web; Google appears only when Auth reports it enabled and returns through
  `de.enduva.app://auth-callback`, which must be on Auth's redirect allow-list (`supabase/config.toml`, and
  `tools/supabase-auth-bootstrap.mjs` for production). Tokens live in the Keychain, which an unsigned build
  (`CODE_SIGNING_ALLOWED=NO`, as in `scripts/test.sh`) can't write, so such a build forgets the session on relaunch.
- **Sign in with Apple** (task 0.14): native `ASAuthorizationAppleIDProvider` with a nonce (its SHA-256 to Apple,
  the raw value to Auth's `id_token` grant), shown when Auth enables Apple. The entitlement is in
  `Config/Enduva.entitlements`. After signing in, the app sends Apple's `authorizationCode` to
  `POST /v1/me/apple/tokens`; the API redeems it with the bundle ID and keeps the refresh token, so account deletion
  (Profile → Delete account) revokes the Apple authorization. If the API has none (`GET /v1/me/apple`), deletion
  first asks the user to confirm with Apple; if that fails, it deletes anyway and explains how to remove Enduva under
  Settings → Sign in with Apple. Needs a signed build on a device or a simulator with an Apple ID.
- **Signing:** automatic, Team ID `4K9Y59Z87Y` in `Config/Shared.xcconfig`; the git-ignored `Config/Local.xcconfig`
  can override it. Bundle IDs: `de.enduva.app`, `de.enduva.app.watchkitapp` and
  `de.enduva.app.widgets`.
- **Training load** (#711): Today, Training and the load detail fetch the current series when they appear, when
  the app becomes active and after an activity sync. While the API reports a pending calculation, the visible screen
  keeps the previous values labelled as pending and checks every five seconds. Otherwise a visible reading expires
  after 15 minutes. A failed refresh keeps the last successful reading and retries on the next five-second check.
  A late response cannot replace a newer result.
- **Nutrition widgets** (task 3.10): Home Screen (small, medium) and Lock Screen (circular, rectangular) widgets with
  today's kcal left, macros and water against the day's targets. The app writes a snapshot to the App Group
  `group.de.enduva.app` (`NutritionWidgetStore` in EnduvaKit) after every diary load or change, when the targets are
  read and when it goes to the background, then reloads the timelines; the widget only reads that file (no network or
  sign-in). From local midnight it shows "nothing logged yet" until the app writes the new day. Sign-out and account
  switch remove the snapshot. There is no water target in the API yet, so the widget uses a flat 2 l. Tapping a widget
  opens the diary on today (`enduva-widget://nutrition`). The App Group must be registered in the developer portal
  and assigned to `de.enduva.app` and `de.enduva.app.widgets` (docs/runbooks/testflight.md).
- **Planned workouts on the Watch** (task 4.4): Profile → "Send planned workouts to Apple Watch" (off by default,
  per account) schedules the open endurance sessions of the next 14 days in the Workout app with WorkoutKit
  (`WorkoutKitScheduler`). Interval workouts become custom workouts (warm-up, blocks, cool-down, step alerts), a
  session with a heart-rate zone a custom workout with a zone alert, others a goal workout (distance, else time).
  Sports the Workout app doesn't take (`other`) are skipped and counted on the card. The planned session's id is the
  `WorkoutPlan`'s id and what was sent is kept in `UserDefaults`, so the sync (`WorkoutScheduleModel` in EnduvaKit,
  tested with a mock scheduler) is idempotent: it runs on launch, on return to the foreground and after the app
  moves, skips or generates sessions; a moved or changed session is scheduled again, a skipped or done one, one of an
  archived plan or one past the window is removed. Sign-out and an account switch remove all of the app's scheduled
  workouts. No new entitlement or usage string (the app has HealthKit); the permission prompt is WorkoutKit's own.
- **Watch logging** (task 2.8b): the Watch starts a routine's workout in an `HKWorkoutSession` (traditional strength
  training, heart rate) and saves the `HKWorkout` itself, tagged with the Enduva workout id, `enduva_recorder = watch`
  and its session id. Sets are written to the Watch's own sync store (`WatchStrengthStore`) and sent straight to the
  API with the Watch's own session when it is active and a network is there, also with the phone off; a finished
  workout is sent at once. Weight and reps are set with the Digital Crown, the rest ends with a haptic. The state is
  `WatchWorkoutModel` in EnduvaKit (tested there), the views are in `EnduvaWatch`. Mirrored sessions and the single
  Health save authority across devices are task 2.9.
- **Watch tests:** there is no hosted Watch test target. On CI's watchOS simulator, a test host app fails to launch
  ("Application has termination assertions", then "The test runner hung before establishing connection"). The
  Watch app's bundle (strings, Info.plist) is checked by `EnduvaTests` inside the copy embedded in the iPhone app.
  Shared logic belongs in EnduvaKit, whose tests run in the iPhone scheme. The iPhone build also builds the embedded
  Watch app, so CI checks the Watch String Catalog from it; `scripts/test.sh watchos` builds the Watch app alone, for
  local use. Running EnduvaKit's tests on the watchOS simulator as well took ~20 minutes in CI, almost all of it
  waiting for the test runner to start. You can still run them locally with the `EnduvaWatch` scheme's test action.

### Checking a missing HealthKit route

In Training → Health, a pending GPS upload means the route was found locally. Use **Check for route** on a recent
workout to compare its samples with the server and restore missing data without recreating the activity.
Individual HealthKit import queries time out after 30 seconds. Uploads start newest first and stop scheduling
more after 45 seconds per pass. The current request can finish later and outstanding uploads remain queued.
The web run detail hides an overlapping mile series only when the metric and imperial series cover the same
time span and distance. The original laps remain stored.

## Interactive charts

The training-load, VO2max and strength charts share the period picker and Swift Charts selection overlay.
Activity charts use a shared elapsed-time selection and zoom window. Use the slider to move the window.
The server sends up to 500 downsampled points per channel and a separate route without timestamps.
