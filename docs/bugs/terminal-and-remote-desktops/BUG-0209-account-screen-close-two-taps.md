# BUG-0209: The account screen's X needed two taps after scrolling

- Area: Shell; account screen on a phone, shared dialog primitive
- Status: Fixed
- Reported: 2026-12-01 (owner, iOS Safari)

## Seen

Opening the account screen from the avatar, scrolling it and then going back
up to the X: the first tap did nothing, the second closed it. Every time.

## Cause

The X lived inside the element that scrolls. `account-sheet.tsx:92-104` drew
it as the first child of `DialogContent`, whose surface is the scroller
(`DIALOG_SURFACE` in `packages/ui/src/components/dialog-surface.ts`:
`overflow-y-auto`). Scrolled down, the X scrolls away with the rows (harness:
its top went from 20 to -1358px), so the only way to it is to scroll back up,
and the flick that gets there leaves the list gliding or bouncing at the top.
WebKit on iOS does not turn a touch on a scroller that is still moving into a
click: it only stops the scroll. That is WebKit's intended behavior, pinned by
its own layout tests `fast/scrolling/ios/click-events-during-momentum-scroll-in-overflow.html`
(a tap inside the gliding scroller gets no click) and
`...-in-overflow-after-tap-on-body.html` (a tap outside it does).

Ruled out: hover (Tailwind's `hoverOnlyWhenSupported` is on, so no `hover:`
rule applies on a touch screen); a DOM change during the tap that WebKit's
content-change observer would treat as a hover (recorded with a
MutationObserver from `touchstart` to `click` in the WebKit harness: nothing
changes before the click); the swipe-back and sheet-swipe handlers (neither
claims a tap that does not move); Radix's outside-press handling (the X is
inside the content). One tap closes it in WebKit and Chromium emulation both
before and after the fix, which is consistent with a cause that only a real
iOS scroller has.

## Changed

- `packages/ui/src/components/dialog.tsx`: `DialogScreen`, a whole-screen
  dialog whose title and close sit in a bar outside the box that scrolls (the
  way a phone's settings screens hold their navigation bar). The close is a
  real `Dialog.Close` marked `data-swipe-back`, so swiping the screen right
  closes it as the other whole-screen dialogs do.
- `apps/web/src/components/account-sheet.tsx`: drawn with `DialogScreen`.
- Sweep: the rail's phone screen (`packages/ui/src/shell/mobile-nav.tsx`) had
  the same X inside the scroller and now uses `DialogScreen` (BUG-0211). The
  other whole-screen dialogs with their own close (conversation info, media
  editor, search) already clip their surface and scroll an inner pane. A
  source sweep in the test keeps it that way.

## Verified

- Harness, WebKit (iPhone) and Chromium (Pixel 7), 360 and 390px, light and
  dark: after scrolling to the end, the X stays at the top (20px), is outside
  the scroller, and one tap closes the screen.
- `test/ui/phone-screen-close.test.tsx`: the close is outside the scroller and
  one press after a scroll closes; the rail screen uses it; no whole-screen
  dialog that drops the corner close lets its surface scroll.
- `test/components/phone-tabs.test.tsx` (the account screen's existing tests).

## Not verified

- On a real iPhone: no emulator reproduces iOS momentum scrolling, so the
  double tap itself was never seen here, only its precondition (the X inside a
  scroller) removed.
- The corner X of an ordinary dialog (`DIALOG_CLOSE`) is also inside its
  scrolling surface; a long sheet scrolled back to it can show the same first
  tap. Changing that means moving the scroller of every dialog (581 call
  sites); left as is, noted here.
