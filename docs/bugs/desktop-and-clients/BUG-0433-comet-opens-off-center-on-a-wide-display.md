# BUG-0433: Comet sometimes opened far to the right of the screen, over another app

- Area: Desktop app
- Status: Fixed, watching (reopened 2026-12-25)
- Reported: 2026-12-20 (owner, again; navbar Search button)
- Where: `clients/desktop/src/main/launcher.ts` (`checkViewport`, `settle`),
  `clients/desktop/src/main/launcher-placement.ts` (`launcherBounds`,
  `LAUNCHER_PANEL_CSS`)

## Seen

Clicking the Search button in the navbar opened Comet, but the panel sat about
three quarters of the way across a single very wide display, partly over
another program, instead of in the middle. It comes and goes. It was fixed
once before (desktop 0.1.198) and came back.

## Cause

Comet is a clear window that covers the work area, and its page centers the
panel inside it. So the panel is only central while the window really is the
size it was asked to be. Windows sometimes sizes a window by the scale factor
of the display it came from (electron/electron#10862) while still reporting the
asked bounds. A window 1.5 times too large puts the center of the panel at 75%
of the screen, which is the position that was seen.

The earlier fix noticed this only when the page pushed a size report, and
corrected it by asking for the same bounds again, at most twice. The report can
come before the window has its final size, or not come at all when Windows
kept the wrong size (no resize happens), and asking for the same bounds from
the same state gives the same wrong size. After two tries it gave up silently.

## Changed

- After every show and display change the main process asks the page its size
  itself, six times over the next three seconds (`settle`), and corrects each
  time it is off. It no longer depends on the page speaking first.
- The first correction asks for the wanted bounds again from a small hop. If
  the window still comes out the wrong size, the next asks are for the size
  that comes out as the wanted one under the scale Windows keeps applying
  (`nextAsk`), relative to the last ask so a late report cannot overshoot.
- Up to six corrections per show (was two), and none once the window is hidden
  or shown again (a generation counter drops stale checks).
- Tests: `launcher-placement.test.ts` (`nextAsk`), `launcher-warm.test.ts`
  (page asked as the window settles; bounded corrections).

## Not verified

No desktop window was opened for this (no display with a mismatched scale
factor was available). The cause is inferred from the position (75% = center
of a 1.5x window) and from how the earlier fix could give up; it is not
reproduced. The compensation relies on the page's `innerWidth` being the real
size of the window.

## If it happens again

Note the display arrangement and scale of each display, whether the click came
from the navbar button or the hotkey, and whether the panel moved to the middle
a moment after opening (then the correction works but is slow: adjust
`SETTLE_MS`) or stayed off (then the page's size does not follow the window).

## Reopened 2026-12-25

### Seen

On desktop 0.1.209 Comet still opened off center. Displays: a 5120x1440 primary
one and two 1920x1080 ones above it.

### What failed

Both earlier fixes kept the design: a clear window covering the whole work area,
the panel centered by the page inside. Every wrong window size moved the panel,
so each fix tried to detect and undo the wrong size after the fact (size reports
from the page, repeated `setBounds`, a compensated size). That did not hold in
use, and nothing was recorded on the machine to say why.

### Changed

- The window is the size of the panel and its results (800x720 CSS pixels, times
  the page's zoom), not of the work area: `launcherBounds`. It is centered on
  `screen.getDisplayNearestPoint(cursor)`, a fifth of the way down its work area.
- The panel is pinned to the window's top and to a fixed distance from its left
  (`LAUNCHER_PANEL_CSS`, injected on every load, so an instance of any version
  gets it). It grows downward, and a window wider than asked does not move it.
- After a show and after a display change the window's bounds and the page's
  size are checked twice and set again if they differ. The `nextAsk`
  compensation, the page's size reports and the `launcher:viewport` channel are
  gone.
- Each show writes one `launcher-show` line to `perf.log`.

How others do it: Cerebro places a fixed-width window on the display nearest the
pointer (`app/main.development.js`); ueli keeps a panel-sized window
(`src/main/Core/SearchWindow`). Raycast's Windows source is not public. The
Electron mixed-scale problem is electron/electron#10862, still open.

### Not verified

No window was opened: unit tests only. The CSS override has not been seen in a
real page, and the cause on the owner's displays is not reproduced.

### If it happens again

Read the last `launcher-show` lines in `perf.log`: `asked` against `settled`
says whether Windows kept the window where it was put, and `inner` and `dpr`
whether it was drawn at the size and scale asked.
