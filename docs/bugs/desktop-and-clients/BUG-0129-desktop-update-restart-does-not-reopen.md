# BUG-0129: Restarting into a desktop update closed Polaris and it never came back

- Area: Desktop (Windows)
- Status: Fixed, watching
- Reported: 2026-11-30 (owner: "pressed Update, it installed, but the app did not reopen by itself, which it always did")
- Versions affected: every Windows Squirrel install up to 0.1.149 (the fix ships in 0.1.151)

## Seen

On Windows the restart into an installed update closed the app and nothing
opened again. The owner reopened it by hand. The update of the same afternoon
had to be pressed several times before it went through.

## Cause

Read from the owner's own Squirrel logs (`%LOCALAPPDATA%\polaris\Squirrel-*.log`,
times local):

- 23:30 on 11-29: 0.1.144 installed 0.1.148 in the background. Nobody restarted,
  so 0.1.148 sat waiting with the restart button showing.
- 00:17:30: a check from the same 0.1.144 process found 0.1.149 and Squirrel
  started downloading it (`Update.exe --update`, 160 MB).
- Before that download finished, the waiting restart was pressed. Electron's
  `autoUpdater.quitAndInstall()` on Windows calls `squirrelUpdate.processStart()`
  and then `app.quit()`. `processStart` goes through the single Update.exe slot
  Electron shares with checks and downloads (`spawnUpdate` in
  `lib/browser/api/auto-updater/squirrel-update-win.ts`, Electron 44.3.0). With
  the download in it, it throws `AutoUpdater process with arguments
  --processStartAndWait,polaris.exe is already running` inside a promise nobody
  reads, and `app.quit()` runs anyway. The app quit with nothing to reopen it:
  `Squirrel-ProcessStart.log` has no `--processStartAndWait` entry at that time.
- The download was a child of the app that had not been detached, which Node
  kills when the app exits. It stopped mid-file. At 00:18:40 the next check found
  `polaris-desktop-0.1.149-full.nupkg` corrupted (`File contains corrupted data`)
  and downloaded it again. That is the attempt that "did not go through".
- 00:18:36: the owner opened 0.1.148 by hand. Its first check installed 0.1.149
  by 00:19:04. The restart at 00:19:30 had no download in flight, so Squirrel
  opened 0.1.149 at 00:19:45, once the old process had ended (it took 14 s).

Nothing in `updates.ts` changed in 0.1.147 to 0.1.149. What changed was a
release landing while another one was still waiting for its restart, which is
the case today's three releases in a row produced.

## Changed

- `clients/desktop/src/main/updates.ts`: on Windows, restarting into a Squirrel
  update starts `Update.exe --processStartAndWait polaris.exe` itself (detached,
  `squirrelRestart()`) and then quits, without Electron's guarded slot. macOS keeps
  `quitAndInstall()`, since Squirrel.Mac applies the update as the app quits. A
  newer download in flight is dropped and fetched again by the next start's check.
- If Update.exe cannot be started, the restart throws. The app stays open, the
  page's button shows why, and the menu and notice raise a "did not restart"
  notice that tries again when clicked (`restartFromApp` in `index.ts`).

## Verified

`test/main/update-restart.test.ts`: the restart spawns Update.exe with
`--processStartAndWait polaris.exe` detached and never calls `quitAndInstall` on
Windows, even with a newer download in flight. It stays open and says why when
the spawn fails, and keeps `quitAndInstall` on macOS. The test fails against the
previous `updates.ts`. Desktop typecheck is green. Not exercised on a real
Windows install. The first update it applies is the one *after* 0.1.151, because
the restart is run by the version that is already installed.

## If it comes back

Read `%LOCALAPPDATA%\polaris\Squirrel-ProcessStart.log` for a
`--processStartAndWait` line at the time of the restart, and
`%APPDATA%\Polaris\logs\perf.log` for `app-update step=restart` or
`step=restart-failed` (BUG-0131).
