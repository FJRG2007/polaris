# BUG-0131: A failed desktop update said nothing and left no trace

- Area: Desktop
- Status: Fixed, watching
- Reported: 2026-11-30 (owner: updating to 0.1.149 "did not go through" twice, the third try worked)
- Versions affected: every desktop build up to 0.1.149 (the fix ships in 0.1.151)

## Seen

Pressing Update did nothing visible twice. Nothing on screen said why, and
nothing in `%APPDATA%\Polaris\logs` said which way the update had gone or where
it stopped. The cause could only be rebuilt from Squirrel's own logs, and only
the Squirrel half of it.

## Cause

- The two attempts that failed were BUG-0129. The restart was refused while a
  newer download ran, the app quit, and that quit killed the download halfway,
  leaving a corrupted package.
- Every failure in `updates.ts` went to `console.error`, which a packaged app
  writes nowhere. The failure paths were Squirrel's error, Squirrel finding
  nothing, the installer download and an installer that did not start.
- The restart wired to the menu and the notice was a bare call. One that failed
  ended in nothing, or in an uncaught exception from a click.
- After a failure the next try waited out a pause (half an hour and up), with
  no way to ask for it sooner.

## Changed

- `clients/desktop/src/main/updates.ts`: every step writes an `app-update` line
  to `perf.log`, with the version it came from, the version it went to and the
  way it went (`found`, `installed`, `squirrel-failed`, `setup-ready`,
  `setup-failed`, `page`, `restart`, `restart-failed`, `retry`). The lines hold
  only tokens, never a path or a message.
- `retry()` on the update watch tries a failed update again at once.
- The "did not install" notice (`antivirus-help.ts`) gains a **Try again**
  button ahead of **Download page**.
- The menu and the notice restart through `UpdateReadyState.install()`
  (`restartFromApp` in `index.ts`). A restart that fails raises "Polaris X did
  not restart" with the reason, and clicking it tries again. The page's button
  shows the reason it is given, and on the settings page the restart button
  stays there to try again (`this-device-app.tsx`).

## Verified

`test/main/update-restart.test.ts` covers the trace steps, the spawn failure
that keeps the app open and returns a reason, and `retry()` asking Squirrel
again while a plain check does not. `test/main/antivirus-help.test.ts` covers
the Try again action. `test/account/app-settings-view.test.tsx` covers the
settings restart that fails. Not exercised on a real install.

## If it comes back

`grep app-update %APPDATA%\Polaris\logs\perf.log` gives the path and the step
where it stopped. Squirrel's own reason is in
`%LOCALAPPDATA%\polaris\Squirrel-Update.log` and `Squirrel-CheckForUpdate.log`.
