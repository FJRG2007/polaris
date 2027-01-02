# BUG-0571: A terminal opened from the web reconnects in a loop and never shows its output

- Area: Terminals; web viewer
- Status: Fixed, not exercised against a released terminal
- Reported: 2027-01-02 (owner)
- Where: `dashboard/apps/web/terminal-relay.mjs` (`PANE`, `onControllerFrame`),
  `dashboard/apps/web/src/app/(app)/terminals/terminal-viewer.tsx`

## Seen

Opening a connected terminal showed its name and "Type here", and the screen
went round and round. The server handed out a new one-shot ticket every 1.5 s,
each one spent, and its log had no refusal.

## Cause

Polaris Terminal names a pane `Pane <id>`, with a space. The relay accepted only
ids with no spaces and took anything else for a broken frame, so it closed the
socket the moment the viewer asked to watch the pane. The live output had never
worked with a real terminal: every test named its pane `p1`.

Two things hid it. The relay did not log a viewer's socket it closed itself. And
the viewer started its backoff over as soon as it had listed the panes, so it
came back every second instead of waiting longer each time (BUG-0530's fix made
it retry; before, it stopped with an error).

## Fix

- Spaces are accepted in a pane id, in the relay and between nodes.
- An id it does not take is answered with `watch_end` / `invalid`, and the viewer
  stops and says so.
- The relay logs the viewer and controller sockets it closes, with the reason.
- The viewer's backoff starts over only after ten seconds on screen.

## If it happens again

The web container's log lines starting `polaris ws: terminal`, and how far apart
the terminal's rows in `DeployTicket` are.
