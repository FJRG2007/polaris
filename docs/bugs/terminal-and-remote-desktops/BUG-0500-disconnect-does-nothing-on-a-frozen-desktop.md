# BUG-0500: A remote desktop freezes, and Disconnect does nothing

- Area: Remote desktops
- Status: Partly fixed (Disconnect fixed; the freeze is not diagnosed)
- Reported: 2026-12-30 (owner)
- Where: `dashboard/apps/remote-desktops/src/screens/engines.ts` (`openRdp`, `openVnc`, `endingOnce`), `session-screen.tsx`

## Seen

While using one of "My computers", the remote desktop froze. Pressing Disconnect
did nothing; the screen stayed on the frozen desktop.

## Cause

Disconnect told the RDP or VNC client to shut down and then waited for the
client to report that the session had ended (`session.run()` settling for RDP,
the `disconnect` event for noVNC). Only that report moved the screen to "You
disconnected". A client that is frozen never reports it, so the screen waited
forever.

Why the client froze is not known yet: no log, browser or desktop version, or
protocol was collected.

## Fix

Disconnect now ends the session on the screen at once and shuts the client down
behind it. The end is told to the screen only once (`endingOnce`), so the
client's own late report changes nothing. #2136.

## Guard

`dashboard/apps/web/test/remote-desktops/disconnect-always-ends.test.ts`.

## If it comes back

Web or desktop app; whether only the remote picture froze or the whole page
stopped responding; RDP or VNC; and the browser console around the freeze.
