# BUG-0395: Menus stay open over a remote desktop session

- Area: Remote desktops; Shell
- Status: Fixed, watching
- Reported: 2026-12-14 (owner)
- Where: `dashboard/apps/remote-desktops/src/screens/outside-press.ts`,
  `dashboard/apps/remote-desktops/src/screens/session-screen.tsx`

## Seen

The app switcher, the workspace menu and the account menu close on a click
anywhere else, except on the remote screen of a session or its bar: there they
stay open over the session.

## Cause

Those menus close on a press outside them, which they hear on the document. The
remote screen (noVNC) stops propagation of every press it takes, so a press on
the session never reached the document.

## Changed

The session's frame hears the press first, in the capture phase, and while a
menu or popover is open tells the document that a press landed outside it. A
press on the trigger of an open menu is left to that trigger.

## Verified

- Regression test: `test/remote-desktops/outside-press.test.tsx`.
- Not checked against a live remote session in a rendered browser.

## If it happens again

Which menu stayed open, where the press landed (remote screen, bar, phone
controls), and whether the session ran in the desktop app or a browser.
