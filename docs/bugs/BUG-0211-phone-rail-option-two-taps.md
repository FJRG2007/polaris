# BUG-0211: An option in the phone's rail screen needed two taps

- Area: Shell; rail drawn as a whole screen on a phone
- Status: Fixed (close); rows: platform behavior, see Not verified
- Reported: 2026-12-01 (owner, iOS)

## Seen

In the rail opened from the header's menu button on a phone, pressing an
option needed two taps.

## Cause

The same as BUG-0209. `packages/ui/src/shell/mobile-nav.tsx:53-72` drew the
phone screen with the same structure as the account screen: title and X inside
the `DialogContent` surface, which is the scroller. A tap on that scroller
while it still glides after a flick is spent stopping it (WebKit's
`click-events-during-momentum-scroll-in-overflow` test).

Evidence that nothing in the page eats the tap: the real `AppNavDrawer` (rows
wrapped in `IntentLink` and `AppActionsMenu`) rendered in the WebKit harness
with iPhone emulation, a MutationObserver recording from `touchstart` to
`click`: the events arrive in order (pointerdown, touchstart, pointerup,
touchend, mouseover, mousedown, mouseup, click), and the only DOM change is
the dialog closing after the click. No `hover:` rule applies on touch
(`hoverOnlyWhenSupported`). One tap on a row after scrolling picks it in
WebKit and Chromium emulation.

## Changed

- `packages/ui/src/shell/mobile-nav.tsx`: the phone screen is a
  `DialogScreen` (BUG-0209): the bar with the X stays put outside the list.

## Verified

- Harness, WebKit and Chromium, 360 and 390px, light and dark: after
  scrolling the list, one tap on a row picks it and closes the screen; the X
  stays outside the scroller.
- `test/ui/phone-screen-close.test.tsx` ("is what the rail's phone screen is
  drawn with").

## Not verified

- On a real iPhone. A row is necessarily inside the list that scrolls, so a
  tap on a row while the list is still gliding stops it instead of opening the
  row; that is how iOS lists behave everywhere, native ones included, and is
  not something a page can change. If the owner sees two taps on a row with
  the list at rest, that is a different cause and this entry is to be
  reopened.
