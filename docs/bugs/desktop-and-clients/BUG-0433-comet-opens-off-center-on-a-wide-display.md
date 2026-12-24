# BUG-0433: Comet sometimes opened far to the right of the screen, over another app

- Area: Desktop app
- Status: Fixed, watching
- Reported: 2026-12-20 (owner, again; navbar Search button)
- Where: `clients/desktop/src/main/launcher.ts` (`checkViewport`, `settle`),
  `clients/desktop/src/main/launcher-placement.ts` (`nextAsk`)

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
