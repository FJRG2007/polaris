# BUG-0323: A remote desktop that never connected stays "Started" in the log, with no reason

- Area: Remote desktops
- Status: Fixed
- Reported: 2026-12-06, by the owner
- Where: `dashboard/apps/web/desktop-gateway.mjs`, `dashboard/apps/web/src/app/api/deploy/remote-desktop/route.ts`, `dashboard/apps/remote-desktops/src/lib/computers.ts`, `dashboard/apps/remote-desktops/src/screens/session-screen.tsx`, `dashboard/apps/remote-desktops/src/screens/activity-screen.tsx`

## What happened

A computer reachable only over the owner's Tailscale network (a 100.x address),
which the Polaris server is not part of, was opened from Remote desktops. The
connection never reached the desktop, yet the Connection log showed it as
"Started" with Length "-", and nothing on screen or in the log said why.

## Cause

- A session row was created as `requested` ("Started") and only the gateway's
  report moved it on. When no report arrived - the tab closed before the
  WebSocket opened, the gateway restarted, or its report failed - nothing ever
  closed the row.
- Reports carried no reason, and the gateway sent them without waiting, so the
  browser's own "failed" could not say more than "unreachable".
- A timeout to a mesh VPN address read the same as a computer switched off.

## Fix

- The gateway reports `unreachable` and `failed` with a reason (`dialVerdict`:
  private network, no answer, port refused, name not found, jump host problems,
  remote desktop off) and waits for that report before closing the socket.
- The browser settles the session with what it saw (sign-in rejected, took too
  long, lost) and reads the recorded reason back; the screen says it in words
  with the button that fixes it.
- Live sessions are reported alive once a minute. Before the log is read, a row
  still Started three minutes on ends as Failed (`abandoned`), and a Connected
  one that went silent ends as Ended (`lost`) at the time it was last seen.
- The log shows the reason under the result, and the network path it took.

## Verified

Unit and route tests (`dashboard/apps/web/test/remote-desktops/session-outcomes.test.ts`,
`reach.test.ts`) on CI. A real RDP or VNC session against a computer on a
private network was not exercised: there is no Docker or remote computer on the
development machine.

## If it happens again

The row's `reason` and `lastSeenAt`, the sidecar's `polaris desktop:` lines for
that time, and whether the computer's address is on a network the server can
route to.
