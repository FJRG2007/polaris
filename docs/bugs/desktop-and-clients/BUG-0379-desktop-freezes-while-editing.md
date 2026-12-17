# BUG-0379: Polaris desktop sometimes froze while editing things

- Area: Desktop
- Status: Fixed, watching (no deterministic repro)
- Reported: 2026-12-11
- Where: `clients/desktop/src/main/process-queue.ts`,
  `clients/desktop/src/main/launcher-stores.ts`,
  `clients/desktop/src/shared/compositing.ts`,
  `clients/desktop/src/main/windows.ts`,
  `clients/desktop/src/preload/compositing.ts`,
  `clients/desktop/src/preload/app.ts`,
  `dashboard/apps/web/src/app/globals.css`

## What happened

The desktop window stopped answering for a few seconds at a time while the
owner was editing (forms, dialogs), then caught up.

## Measured

Read from the app's own `perf.log` (`%APPDATA%\Polaris\logs\perf.log`, written
by `main/perf-watch.ts` and `main/hang-watch.ts`) on the machine that saw it,
2026-11-27 to 2026-12-11:

- The main process stalled: 6 `main-stuck` lines (5 s and more, the longest
  24 s) and 56 `loop` lines with a single delay of 2 s or more (up to 7.5 s).
  A stalled main process freezes the whole window on Windows, whatever the
  page is doing: input, resizing and IPC all go through it.
- 29 `loop` lines caught 10 or more child processes alive at once
  (`ProcessWrap:15`, `PipeWrap:46`); 16 of them (55%) were 2 s+ stalls,
  against 32% of the lines without that burst. The 4.4 s and 7.5 s stalls
  beside the `main-stuck` lines of 2026-12-11 10:54 and 20:20 are both such
  bursts.
- Every `start` line reads `compositing=disabled_software
  raster=disabled_software`: the window is drawn without the graphics card.
  The page's slow inputs (`page kind=event`) spent their time waiting for the
  frame (`present=759`..`881` ms), not in handlers (`processing=0`..`5`).

The machine was also under heavy CPU load from other work at the time, which
stretches every one of these. The freeze was not reproduced on demand, and no
headless trace of the edit screens was taken: this development machine has no
Docker and no database, so a signed-in dashboard cannot be served to profile.

## Cause (likely, with the evidence above)

1. **Process bursts on the main thread.** The launcher's program listing
   (`launcher-apps.ts` `read()`, refreshed when a Start menu, Desktop or
   `%LOCALAPPDATA%\Programs` file changes - any self-updating app) starts every
   `reg query` and PowerShell it needs in one `Promise.all`. Node's `execFile`
   creates the process synchronously, which an antivirus scanning each new
   process or a loaded CPU stretches to hundreds of milliseconds; fifteen of
   them back to back held the main process for seconds.
2. **A full-window backdrop blur drawn in software.** Every dialog's backdrop
   is `backdrop-blur-[2px]` (`packages/ui/src/components/dialog-surface.ts`).
   With software compositing that blur of the whole window is redone on the
   CPU for each frame the dialog changes, so each key typed into a dialog
   waited on it.

## Fix

- `process-queue.ts`: a queue that runs at most N tasks at once. The listing's
  `run()` (`launcher-stores.ts`, the one place every `reg query` and
  PowerShell of the listing goes through) runs 2 at a time, so each process
  creation is its own turn of the event loop and input and IPC are handled
  between them. A listing takes a little longer in the background; the
  launcher keeps showing the last one meanwhile.
- `shared/compositing.ts` + `main/windows.ts` + `preload/compositing.ts`: the
  main process reads `app.getGPUFeatureStatus().gpu_compositing` when it opens
  a Polaris window and, when it is not `enabled*`, passes
  `--polaris-software-compositing` to the preload, which marks the page's root
  `data-software-compositing` before anything is drawn. `globals.css` drops
  `backdrop-filter` under that mark; the dim stays. A window with the graphics
  card is unchanged.

## Not changed, checked

- Settings reads (`main/settings.ts`) are synchronous but small and not on any
  per-keystroke path; the window-place write is debounced.
- The title-bar color follower (`shared/title-bar.ts`) is throttled to one
  read per frame and only sends on a change.
- The page's own per-input listeners (`lib/work-in-progress.ts`, the title
  tooltips' observer) do constant work per event.

## Regression tests

- `clients/desktop/test/main/process-queue.test.ts`: at most `limit` tasks
  start in the same turn, the rest start in order as earlier ones finish, and
  a throwing or rejecting task frees its slot.
- `clients/desktop/test/shared/compositing.test.ts`: Chromium's software
  states are read as software, `enabled*` and an unknown answer are not, and
  the dashboard's stylesheet drops `backdrop-filter` under the root mark.

## If it happens again

Send `perf.log` from the time it froze. A `main-stuck` line with a
`ProcessWrap` count of 3 or less points away from the listing; `page
kind=longtask` lines point at the page; `present=` high with `processing=`
low points at drawing. In the frozen window, Developer tools -> Performance
across the freeze shows which.
