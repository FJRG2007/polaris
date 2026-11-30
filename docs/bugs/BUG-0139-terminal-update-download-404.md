# BUG-0139: Polaris Terminal found every update and downloaded none of them

- Area: Terminal
- Status: Fixed, watching
- Reported: 2026-11-30, and several times before (owner: "auto-update and update from Polaris Terminal do not work")

## Seen

Polaris Terminal on Windows never updated itself, and Settings said "Up to
date" while a newer release was on the Downloads page. Earlier fixes
(BUG-0135, the five-tag lookup) changed which release was picked and never
reached the step that failed.

The owner's own log (`%LOCALAPPDATA%\polaris\PolarisTerminal\data\logs`),
from 0.2026.11.30.02.00, on every poll:

```
Downloading https://github.com/FJRG2007/polaris/releases/download/v0.2026.11.30.11.53.oss_00/PolarisTerminalSetup.exe ...
Error downloading update HTTP status client error (404 Not Found) for url (...)
```

## Reproduced

`live_update_harness` in `clients/terminal/app/src/autoupdate/mod_tests.rs`
runs the app's own release check, update decision and Windows download against
the real GitHub API, from an older installed version
(`POLARIS_TERMINAL_HARNESS_FROM`, default `v0.2026.11.30.02.00.oss_00`):

```
cargo test -p polaris-terminal --lib live_update_harness -- --ignored --nocapture
```

On main before the fix it picked `v0.2026.11.30.11.53.oss_00`, decided to
download it, and failed with the same 404 as the owner's log. The release
lookup, the date-based version ordering and the asset name
(`PolarisTerminalSetup.exe`) were all correct.

## Cause

Terminal releases are tagged `terminal-v0.YYYY.MM.DD.HH.MM.oss_NN`; the build
reports the version after the prefix (`GIT_RELEASE_TAG`). The update check
strips the prefix so the version compares equal to the installed build, and
`release_assets_directory_url` then built the download address from that
version, without the prefix. Every installer address it produced was a 404, on
Windows, macOS and Linux alike, since the first `terminal-v*` release.

The failure was invisible: a failed download put the updater back in
`NoUpdateAvailable`, so Settings said "Up to date", and the tab bar showed
nothing.

## Changed

- `github::release_tag` adds the prefix back; the download address
  (`release_assets_directory_url`) and the release page link both use it.
- The Windows installer and the Linux AppImage are checked against the
  SHA-256 digest GitHub records for the release asset. A mismatching download
  is refused, and a cached Windows installer that does not match is
  downloaded again instead of being run. The macOS disk image is streamed to
  disk and not checked yet.
- On the open-source channel a failed download announces the version with
  "Get it from GitHub" (the release page) instead of "Up to date", and the next
  poll retries the download.
- The Downloads page's Polaris Terminal card says that an install that sees a
  new version but never installs it needs this download once.

## Installs already out there

Every released build up to and including `0.2026.11.30.11.53.oss_00` has the
404 and cannot install the fixed release by itself. Those installs need the
installer from the Downloads page (or the GitHub release) once; from the
fixed release on, updates install themselves.

## Not verified here

The install step itself (the Inno Setup installer run with `/SILENT
/update=1 /DIR=...`, waiting for the app to exit, replacing the files and
relaunching) was not run on the development machine: it would replace the
installed Polaris Terminal and open a window. It is unchanged from upstream.
An install in `C:\Program Files` (all users) asks for elevation when the
installer starts, through Inno Setup's `UsePreviousPrivileges`; declining it
leaves the old version installed and closed.
