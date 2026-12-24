# BUG-0392: A provider's sign-in page, shown during a round trip, had no way back

- Area: Desktop app
- Status: Fixed
- Reported: 2026-12-14 (owner, Calendar > link Google)
- Where: `clients/desktop/src/main/navigation.ts` (`tripHome`),
  `clients/desktop/src/main/windows.ts` (`contain`),
  `clients/desktop/src/shared/title-bar.ts` (`tripBackScript`)

## Seen

Linking an account (Calendar > link Google) sends the window out to the
provider's own sign-in page. That page is not the Polaris, so it gets the
operating system's native frame and none of the dashboard's chrome - no Back
button, no address bar. The only way out, short of the Alt+Left / Cmd+[
shortcut nobody discovers on their own, was to quit the app.

## Cause

`contain` (`windows.ts`) already tracks whether the window is out on a
provider's round trip (`trip`, from `mainFrameStep`), but did nothing to give
the provider's own page a way back - it only waited for `did-navigate` to land
back on the Polaris.

## Changed

- `tripHome` (`navigation.ts`) picks where the way back goes: the last
  dashboard screen seen before the trip started, or the Polaris's home when
  none was seen (a window that opened straight onto the trip) or the one seen
  was on another server.
- `contain` now remembers that last dashboard screen (`home`, updated on
  `did-navigate` and `did-navigate-in-page`) and, on `dom-ready` for any page
  of a trip that is not on the Polaris, injects `tripBackScript` into an
  isolated world (`TRIP_BACK_WORLD`) so the provider's own scripts never see
  it.
- `tripBackScript` (`title-bar.ts`) draws a "Back to Polaris" button in a
  closed shadow root, so the provider's styles never reach it either - in the
  window buttons' band when the window has one (not on macOS, and only with
  the overlay title bar), else pinned to a corner. Its title names the
  existing Alt+Left / Cmd+[ shortcut, which still works unchanged. The button
  assigns `window.location` to the remembered screen; the link itself is still
  validated as a web address before use.
- The account link itself is unaffected: the callback still lands on the
  Polaris's own session the same way it always did, and `trip` still clears on
  `did-navigate` once a Polaris page is shown again.

## Verified

- New test `clients/desktop/test/shared/trip-back.test.ts`: the script draws
  exactly one button (no duplicate on a second injection), the button goes to
  the remembered screen and shows the shortcut in its title, an address with
  quotes is kept as a string rather than concatenated and a non-web scheme is
  refused, and `tripHome` picks the last dashboard screen or falls back to
  home for a null or foreign one.
- `clients/desktop` test suite passes.

Not verified: a real provider's sign-in page (Google, etc.) in the packaged
app, and the button's placement next to the window buttons on Windows/Linux at
a non-default zoom or text size.
