# Apple CI runners

Where the macOS jobs run:

| Workflow                                                 | Job            | Runner                                                            |
| -------------------------------------------------------- | -------------- | ----------------------------------------------------------------- |
| [`ci.yml`](../../.github/workflows/ci.yml)                 | `swift-client` | `ubuntu-24.04`, official Swift image                              |
| [`ci.yml`](../../.github/workflows/ci.yml)                 | `apple-lint`   | `ubuntu-24.04`, official Swift image + SwiftLint's Linux release  |
| [`ci.yml`](../../.github/workflows/ci.yml)                 | `apple`        | GetMac `getmac-tahoe-rc`, or GitHub's `xcode-27` for forks (below) |
| [`testflight.yml`](../../.github/workflows/testflight.yml) | `upload`       | GetMac `getmac-tahoe-rc`                                          |

## GetMac

[GetMac](https://getmac.io/docs/github-runners/getting-started) provides hosted Apple Silicon runners for GitHub
Actions. Each job gets a fresh M4 VM (4 cores, 8 GB) that is deleted when the job ends, so nothing carries over between
runs. We use the `getmac-tahoe-rc` image: macOS 26.6 with Xcode 27.2 as the default (`/Applications/Xcode_27.2.app`)
and the iOS 27.2 simulator runtime ([labels](https://getmac.io/docs/runner-images/workflow-labels),
[installed tools](https://getmac.io/docs/runner-images/installed-tools)). The plain `getmac` / `getmac-latest` labels
only have Xcode 26.6, which can't build the iOS/watchOS 27 apps.

The `apple` job's first step selects the Xcode whose version equals `XCODE_VERSION` in `ci.yml` and fails with a clear
error if the image has none. Bumping `XCODE_VERSION` means checking the image list first.

**Owner setup:** connect GitHub in the GetMac dashboard ("GitHub Runners" → "Connect GitHub") and allow the
`soeenplop/enduva` repository, then pick a plan. The plan sets the minutes per month and how many jobs run at once
(Free: 100 minutes, 1 concurrent VM; [pricing](https://getmac.io/pricing)). Jobs beyond the concurrency limit wait in
the queue. Until the repository is connected, jobs with a GetMac label wait for a runner and never start.

## Which runner the `apple` job picks

- **GetMac `getmac-tahoe-rc`:** pushes to `main` and pull requests whose head branch is in `soeenplop/enduva`.
- **GitHub-hosted `xcode-27`:** every pull request from a fork. **Owner rule:** fork code never runs on a billed or
  self-hosted runner. Fork PR workflows also need approval (repository setting).

The check name stays `apple` on both runners, so the `main` ruleset needs no change.

## Emergency: back to `xcode-27`

If GetMac is down or out of minutes, the required `apple` check waits for a runner. Switch the label back in a PR:

- `ci.yml`, `apple` job: replace `'getmac-tahoe-rc'` with `'xcode-27'` in `runs-on`.
- `testflight.yml`: `runs-on: xcode-27`.

`xcode-27` has `/Applications/Xcode_27.2.app` as well, so nothing else changes. A queued job keeps its runner, so
cancel and re-run it after the switch has merged.
