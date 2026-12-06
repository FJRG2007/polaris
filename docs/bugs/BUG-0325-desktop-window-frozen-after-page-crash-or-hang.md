# BUG-0325: The desktop window stays frozen after its page crashes or hangs

- Area: Desktop
- Status: Fixed, watching
- Reported: 2026-12-06 (a person's Polaris desktop app froze on Windows; after updating to 0.1.188 it worked again. No logs, no previous version.)
- Versions affected: every desktop build up to 0.1.188 (the fix ships in 0.1.190)

## Seen

The window stopped reacting. Updating restarted the app, and the restarted app
worked. Nothing was sent, and nothing in the app offered a way to send it.

## Cause

Not proven for this report: there are no logs. What was checked on 0.1.188:

- No change between 0.1.177 and 0.1.188 fixes a freeze. The only performance
  change in that range is e0641a7a7f (the Stream 100's own screen, in 0.1.175).
  The Discord credentials read on every status (d2ec1f7180) came and went in
  0.1.188 itself, so no earlier build had it.
- The main process makes no synchronous `child_process` call. Process
  scanning, registry reads, PowerShell, `tasklist` and `reg query` all run
  asynchronously. The synchronous file reads left are small files read once or
  on a write. `shell.readShortcutLink` is synchronous, but runs only while the
  launcher lists shortcuts: after a Start menu or Desktop change, or on an open
  once the list is 10 minutes old.

What was wrong whatever the cause, and turns any crash or hang into a frozen
window that only quitting ends (which an update does):

- `clients/desktop/src/main/index.ts`: the main window's page crashing
  (`render-process-gone`) left the window showing its last frame. Nothing
  reloaded it.
- A page that stopped answering (`unresponsive`) was written to `perf.log` and
  nothing else. No way out was offered.
- `perf-log.ts` `checkLoop` wrote a main-process stall only when the 99th
  percentile of a 10 s look crossed 250 ms. A single stall of several seconds is
  one sample among hundreds and never moved it, so it left no line.
- A main process that never came back left nothing at all: the `loop` line is
  written by that same process once it is free.
- `perf.log` could only be read by opening `%APPDATA%\Polaris\logs`, which the
  people using the app never do.

## Changed

- `clients/desktop/src/main/page-health.ts`, `page-recovery.ts`: a crashed
  page reloads straight away. A second crash within a minute asks (Reload /
  Close / Copy diagnostics) instead of looping. A page that stops answering
  gets a dialog: Reload ends its renderer and loads it again, Wait leaves it,
  Copy diagnostics copies the logs. The dialog closes itself if the page answers
  again. A window kept in the tray gets no dialog; its page reloads when shown.
- `clients/desktop/src/main/hang-watch.ts`: a worker thread watches a counter
  the main process bumps every second. It writes `main-stuck ms=` to `perf.log`
  at 5 s, 30 s, 2 min and 10 min, and `main-back ms=` once the main process
  moves again. A `main-stuck` followed by the next `start` is a main process
  that never recovered.
- `clients/desktop/src/main/perf-log.ts`: `checkLoop` also writes a look whose
  longest delay reached 1 s.
- `clients/desktop/src/main/diagnostics.ts`, `menu.ts`: "Copy diagnostics" in
  the tray icon, the Help menu and the dialogs above. It copies the version, the
  OS and the newest lines of `perf.log` and `startup.log` to the clipboard.
  Both logs hold only numbers and short tokens. `plugins.log` and `links.log`
  are left out.

## Verify

- `clients/desktop/test/main/hang-watch.test.ts` runs the worker for real,
  blocks the test's thread, and reads `main-stuck` then `main-back` from the
  file.
- `diagnostics.test.ts`, `page-recovery.test.ts`, `perf-log.test.ts`.
- Not exercised in a running Electron on Windows: the dialogs, the reload after
  `forcefullyCrashRenderer`, and the worker inside the packaged app.

## If it comes back

Ask for "Copy diagnostics" from the tray icon. `main-stuck` with no
`main-back`: the main process hung. Read the `loop` lines before it for what it
was waiting on. `unresponsive` / `render-gone`: the page. `page` lines with
`game-front=1` around them: the graphics card behind a full-screen game.
