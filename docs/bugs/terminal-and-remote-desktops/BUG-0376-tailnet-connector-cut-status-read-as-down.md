# BUG-0376: A connected Tailscale network with many machines refused a session as the connector being down

- Area: Remote desktops
- Status: Fixed, watching
- Reported: 2026-12-11
- Where: `dashboard/apps/remote-desktops/src/lib/computers.ts`,
  `dashboard/apps/web/src/lib/remote-desktops-tailnet.ts`,
  `dashboard/apps/web/src/lib/tailscale/tailscale-model.ts`,
  `dashboard/apps/web/src/lib/tailscale/tailscale-service.ts`,
  `dashboard/apps/web/src/app/(app)/admin/domains/tailscale-card.tsx`

## What happened

A path routed over Tailscale refused to start a session with "the connector
is not signed in", and the admin Tailscale card showed the connector as still
starting, on a tailnet that was in fact connected - one with enough other
machines on it.

## Cause

`tailscale status --json` is run inside the connector's container through the
host daemon, which caps a command's output at 16 KiB. A tailnet with many
peers lists every one of them in that JSON, and the full list ran past the
cap; the cut text failed to parse and `parseStatus` reads anything that is
not valid JSON of the expected shape as `starting`, by design (a half-started
daemon is not meant to show as a failure). The session starter and the admin
card both read `starting` as not ready and acted on it: the starter refused
the session outright, and the card withheld the connected state.

## Fix

- `connectorStatus` (`remote-desktops-tailnet.ts`) and `readStatus`
  (`tailscale-service.ts`) ask for the status without the peer list
  (`--peers=false`), which stays well under the cap regardless of tailnet
  size; `readStatus` also re-reads that way whenever a first read comes back
  as `starting` with some output, so a status that is genuinely cut is not
  taken at face value. `peers` is `null` once read this way, in both
  `ConnectorStatus` and `TailscaleStatus`.
- `startSession` (`computers.ts`) only refuses a tailnet path for a state
  that plainly means down (`off`, `stopped`, `needs-login`,
  `needs-approval`, `limited`, `update`) - never for `starting`, since that is
  also what an unreadable or still-settling answer looks like - and reads the
  status twice, 750 ms apart, before concluding either way.
- The admin card shows the device count only once `peers` is a number; it no
  longer shows the connected state's other fields next to a number that was
  never read.

## Regression tests

`dashboard/apps/web/test/remote-desktops/networks.test.ts`: a session starts
through a connector whose status could not be read whole (reads as
`starting` with no login link). `dashboard/apps/web/test/tailscale/tailscale-service.test.ts`:
a status cut at the 16 KiB cap is read as connected, with `peers: null`.
