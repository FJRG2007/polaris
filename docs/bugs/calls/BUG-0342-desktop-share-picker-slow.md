# BUG-0342: Sharing the screen in a desktop call left the picker slow to show screens and windows

- Area: Calls
- Status: Fixed, watching
- Reported: 2026-12-08, by the owner
- Where: `dashboard/apps/web/src/app/(app)/chat/desktop-share-picker.tsx`

## What happened

In a call in the desktop app, pressing share screen opened the picker, but its
screens and windows took seconds to appear, and their pictures longer still.

## Cause

The picker asked the app for the names of what can be shared, waited for that
answer, and only then asked for the pictures. On Windows a names-only listing
takes about a second and a listing with pictures one to two more, so the
pictures waited on the names one after the other. The first opening of a
session also had no earlier list to draw, so it showed placeholder tiles until
the names arrived.

## What was changed

- The names and the pictures of the tab on screen are asked for at the same
  time; whichever lands first is drawn and the other is merged into it. The
  picker falls back to the app's own picker only when neither listing returned
  anything.
- The names are read once when the call's host mounts (not on macOS, which has
  no list), so the first opening already has tiles to draw. That read takes no
  pictures, so nothing stalls while nobody is sharing.

## Tests

- New tests, run by Dashboard CI, in `dashboard/apps/web/test/chat/desktop-share-picker.test.tsx` and
  `desktop-share-picker-warm.test.tsx`: both listings are requested together,
  the picker stays open on the pictures when the names fail, and the first
  opening draws the read-ahead names instead of placeholders.

## Not verified

- Not run in the desktop app; the timings above come from the app's listing
  code, not from a measurement on this change.

## If it happens again

Check whether a new request in the picker's effect waits on another before it
starts, and whether `warmShareList` still runs when the call's host mounts.
