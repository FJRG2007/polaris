# BUG-0397: The desktop app froze for 5-12 s at a time while the screen share picker was open

- Area: Calls; Desktop
- Status: Fixed, watching
- Reported: 2026-12-15 (owner)
- Where: `clients/desktop/src/main/screen-share.ts` (`capture`, `listShareSources`)

## Seen

Desktop 0.1.200 on Windows 11, with a game in front and software compositing
(`compositing=disabled_software` in `perf.log`). The app's own `perf.log` had
127 `main-stuck` entries of 5-8 s, and each one sat beside an `ipc-slow
channel=desktop:share-sources` of 7-12 s, with the event loop's longest pause
(`loop max=`) equal to that answer's time. The main process was held for the
whole listing, so every window of the app stopped answering with it.

## Cause

`desktopCapturer.getSources` runs on the main process. On Windows, filming the
open windows for their pictures took 7-12 s on that machine, and the picker
asked for them again every 10 s while it was open, so the app froze, came back,
and froze again. Listings asking for different things (names, the screens'
pictures, the windows' pictures) ran side by side, so they landed on the main
process at the same moment. A capture that never answered would also have held
the picker until it was closed. The same pattern is reported elsewhere:
overlapping `getSources` calls stalling an Electron app on Windows
(element-hq/element-web#34956), and a `getSources` that never answers with
window icons (nepriyatelev/tolki#135).

## Fix

- Captures run one after another, never two at once; the same question asked
  while one is waiting or running, or answered in the last 2 s, shares that
  answer (the names read when a call mounts and those read when the picker
  opens are one capture).
- A picture round of the windows that took 2.5 s or more marks the machine as
  one where filming windows freezes the app: for the next 5 minutes the windows
  are listed by name only, with no pictures and no icons. The screens keep their
  pictures, which are cheap.
- A capture that has not answered 8 s after its turn answers the page with
  nothing (the picker keeps the names it has) and lets the next capture go.
- The `ipc-slow` and `main-stuck` lines in `perf.log` are unchanged, so the next
  occurrence is measured the same way.

## Tests

`clients/desktop/test/main/screen-share-freeze.test.ts`: captures never
overlap, a repeated question within 2 s is one capture, a capture that never
ends answers null after 8 s, and a slow window round makes the next window
listing names-only while the screens still get pictures. The existing
`screen-share.test.ts` still passes.

## Not verified

Not run in the desktop app on the affected machine. The fix cuts how often the
main process is held; it cannot make the first slow window round shorter, since
that cost is inside Electron's capturer.

## If it happens again

Look in `perf.log` for `ipc-slow channel=desktop:share-sources` and whether it
repeats every 10 s; if it does, check that `windowPicturesPaused` turned on
after the first slow round.
