# BUG-0528: After an update the web terminal says it is offline and closed, and stays that way

- Area: Terminal
- Status: Fixed, not verified end to end
- Reported: 2026-12-31
- Where: `dashboard/apps/web/src/app/(app)/terminals/terminal-viewer.tsx`, `dashboard/apps/web/terminal-relay.mjs`

## Seen

Minutes after a dashboard update, opening a terminal showed "Control is on..."
together with "The terminal went offline. It comes back here once it
reconnects." and "The connection closed. Close this and open the terminal
again." Nothing came back.

## Cause

- The update runs two web containers for a while and then retires the old one.
  A terminal and a viewer still on the old one lose both sockets when it goes.
- The viewer never asked again: its copy promised to, and no code did. A closed
  socket told the person to close and reopen.
- The background sidecar gets no SIGTERM in the container, so a retired node
  never records its terminals as offline; rows kept naming it, and requests were
  forwarded to nobody until they timed out.
- A watch asked of another node was not attached again when the terminal
  dialed this one.
- A late "offline" from a replaced socket could clear the row of the socket that
  replaced it, and a terminal whose presence could not be written stayed held
  and unrecorded.
- The relay logged nothing about connects, disconnects or refusals.

## Fix

- The viewer reconnects with a fresh ticket, backing off to 15 s, and waits for
  a terminal that is away. It is now its own page (`/terminals/<id>`).
- Presence is written in order per terminal and refreshed every minute; a row
  nobody refreshed for three minutes reads as offline. A terminal silent for
  100 s is closed.
- Watches follow the terminal to the node it is on.
- The relay logs connects, disconnects and refusal codes, never keys or tickets.

No Polaris Terminal change: it already reconnects (1 s, doubling to 60 s).

## Guard

- `dashboard/apps/web/test/terminal/viewer-reconnect.test.tsx`
- `dashboard/apps/web/test/terminal/relay.test.ts`, "presence and recovery".

## If it happens again

The web container's log lines starting `polaris ws: terminal`.
