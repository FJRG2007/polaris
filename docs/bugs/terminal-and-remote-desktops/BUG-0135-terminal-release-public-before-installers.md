# BUG-0135: A terminal release was public before its installers, so Windows could not update

- Area: Terminal, Downloads, CI
- Status: Fixed, watching
- Reported: 2026-11-30 (owner: cannot update Polaris Terminal; Downloads showed "Windows - Installer - Not in this release")

## Seen

The dashboard Downloads page showed release `0.2026.11.29.23.49.oss_00` of
Polaris Terminal with "Windows - Installer - Not in this release". GitHub release
`terminal-v0.2026.11.29.23.49.oss_00` had been published at 2026-11-30T00:20:09Z
while run 46325384761 of "terminal release" was still building; the Windows
installer, the disk image and the AppImage arrived later.

## Cause

- `.github/workflows/terminal-release.yml` built the three installers in a
  matrix, and every matrix job attached its file with
  `softprops/action-gh-release`, which creates the release when it is missing
  and publishes it once its own file is up. The first platform to finish made
  the release public with one installer on it.
- The Downloads page (`packages/ui/src/downloads/account/app-releases.ts`) picks
  the newest published release by date and cached that answer for two minutes,
  so it offered the half-attached release and nothing for the other systems.
- The in-app updater (`clients/terminal/app/src/autoupdate/github.rs`) already
  passed over a release without its platform's installer, but then said "Up to
  date" in Settings, and gave up after three tags, so a run of unusable tags
  read as a silent failure.

## Changed

- `terminal-release.yml`: a `draft` job creates the release as a draft
  (`--latest=false`); each platform uploads to the draft with `gh release
  upload`; a final `publish` job checks that `PolarisTerminalSetup.exe`,
  `PolarisTerminal.dmg` and `PolarisTerminal-x86_64.AppImage` are uploaded and
  not empty, then runs `gh release edit --draft=false --latest=false`. A missing
  installer leaves the draft unpublished and the run red; a manual run with
  `publish_partial` is the only way to publish without it.
- `device-plugins.yml`: a release it creates starts as a draft and is
  published after the catalog is uploaded. The other release workflows (desktop,
  cli, extension, companion, streamdeck, dashboard hostd, android, tv) attach
  every file from one job, and both `softprops/action-gh-release` v2.6 and
  `gh release create` with files create a draft first and publish after the
  uploads, so they had no such window.
- Downloads: a platform missing from the newest release is offered from the
  newest of the ten earlier releases that has it, labeled "From version X, not
  in the newest yet" (`pickFileAcross`, `AppDownload.earlier`).
- Terminal updater: up to five tags are tried; the release offered carries the
  newer one passed over and why (`ReleaseCheck`, `SkipKind`), and Settings shows
  "Version X has no installer for this system yet..." or "Could not check for
  updates just now..." instead of "Up to date" (`check_note`).
- `dashboard/scripts/test/release-publish-order.test.mjs`: no matrix job in any
  workflow may publish a release, and the terminal's draft, upload, check,
  publish order is asserted.

## Verified

- `node --test dashboard/scripts/test/release-publish-order.test.mjs`: passes,
  and fails on the previous `terminal-release.yml`.
- Vitest: `packages/ui/test/downloads/app-releases-earlier.test.ts`,
  `apps/web/test/app/app-download.test.tsx`,
  `apps/web/test/updates/app-releases.test.ts`.
- Cargo: `autoupdate::github` tests in `clients/terminal/app`.
- The Settings text was not looked at in a running terminal (no GUI launched on
  the development machine).

## If it happens again

Collect the release's `published_at` and asset `created_at` times
(`gh release view <tag> --json publishedAt,assets`) and the run's job timings:
an asset created after `published_at` means something published the release
before the `publish` job.
