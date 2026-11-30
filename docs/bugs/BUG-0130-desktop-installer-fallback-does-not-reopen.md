# BUG-0130: An update through the release's installer left Polaris closed

- Area: Desktop (Windows)
- Status: Fixed, watching
- Reported: 2026-11-30 (found while tracing BUG-0129)
- Versions affected: every Windows build since the installer fallback (BUG-0042), up to 0.1.149 (the fix ships in 0.1.151)

## Seen

When Squirrel cannot apply an update, the app downloads the release's
`Polaris-Setup.exe` and makes it the restart. Pressing that restart closed
Polaris, installed the new version with nothing on screen, and left it closed.

## Cause

The installer was started with `--silent`, on the belief that it opens the new
version itself afterward. It does not. `Polaris-Setup.exe` is Squirrel.Windows'
Setup (`@electron-forge/maker-squirrel` in `forge.config.js`, not
electron-builder's NSIS, so NSIS flags such as `--force-run` do not apply). Its
`invokePostInstall` (`src/Squirrel/UpdateManager.ApplyReleases.cs`) ends with
`if (!isInitialInstall || silentInstall) return;` before it starts the app with
`--squirrel-firstrun`. A silent install never opens anything.

## Changed

- `clients/desktop/src/main/updates.ts`: the installer runs with no arguments
  (`SETUP_ARGS`). It shows Squirrel's own progress while it installs and opens
  the new version when it is done.
- A failure to start the installer now throws to the press that asked for it,
  and the app stays open. Before, it was logged nowhere anyone could read.

## Verified

`test/main/update-restart.test.ts` ("runs the installer fallback without
--silent"): the fallback spawns `Polaris-Setup.exe` with no arguments and then
quits. The test fails against the previous `updates.ts`. Not exercised on a real
Windows install. Like BUG-0129, it first applies to the update after 0.1.151.

## If it comes back

Look in `%APPDATA%\Polaris\logs\perf.log` for `app-update step=setup-ready`
followed by `step=restart via=setup`, and in `%LOCALAPPDATA%\SquirrelSetup.log`
for the installer's own run.
