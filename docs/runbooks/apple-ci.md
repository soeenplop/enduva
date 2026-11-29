# Apple CI runners

Where the Apple jobs of [`ci.yml`](../../.github/workflows/ci.yml) run:

| Job            | Runner                                                                 |
| -------------- | ---------------------------------------------------------------------- |
| `swift-client` | `ubuntu-24.04`, official Swift image                                   |
| `apple-lint`   | `ubuntu-24.04`, official Swift image + SwiftLint's Linux release       |
| `apple`        | the owner's self-hosted Mac, or the GitHub-hosted `xcode-27` image (below) |

## Which runner the `apple` job picks

- **Self-hosted Mac** (labels `self-hosted, macOS`; today the owner's runner `soerens-mbp`, a plain GitHub Actions
  runner): pushes to `main` and pull requests whose head branch is in `soeenplop/enduva`. GetMac and mac-runner were
  tried and dropped (owner decision, 2026-11-29).
- **GitHub-hosted `xcode-27`:** every pull request from a fork. Fork code never runs on the owner's Mac. Fork PR
  workflows also need approval (repository setting).
- **Fallback:** while the repository variable `APPLE_SELF_HOSTED` is `false`, every run uses `xcode-27`. Set it when
  the Mac is offline or broken, so the required `apple` check doesn't wait for a runner forever; delete it (or set
  anything else) to switch back. A queued job keeps its runner choice, so re-run it after changing the variable:

  ```sh
  gh variable set APPLE_SELF_HOSTED --body false   # hosted only
  gh variable delete APPLE_SELF_HOSTED             # back to the Mac
  ```

The check name stays `apple` on both runners, so the `main` ruleset needs no change.

## Requirements on the Mac

- A self-hosted runner registered to this repository with the labels `self-hosted` and `macOS` (currently
  `soerens-mbp`). Use the runner's **osx-arm64** package on Apple silicon, so Xcode doesn't run under Rosetta.
- **Xcode 27.2** in `/Applications` (any name, e.g. `Xcode.app`). The job's first step picks the installed Xcode
  whose version equals `XCODE_VERSION` in `ci.yml` and fails with a clear error if there is none. Bumping
  `XCODE_VERSION` means installing that Xcode on the Mac first.
- The **iOS simulator runtime** of that Xcode (Xcode → Settings → Components).
- `jq` (macOS ships it in `/usr/bin`).

CI never installs system software on the Mac.

## Hygiene on the persistent machine

- **DerivedData** stays in each runner's workspace (`apps/apple/.build`), so warm runs build incrementally. If a
  stale build ever causes trouble, delete that directory in the runner's work folder.
- **Simulators:** both runners share the Mac's simulators. Each runner uses its own iPhone 18 Pro, `Enduva CI
  <runner name>`, created on the newest iOS runtime the first time it's needed and reused after that. The job shuts
  it down at the end, also when it fails. Two `apple` jobs at once therefore never share a device. After a runtime
  update, the job creates a new device; old ones can be deleted with `xcrun simctl delete unavailable` or in Xcode.
