# BUG-0410: An update dropped an ongoing call and left the account switcher empty

- Area: Calls, Updates, Shell
- Status: Fixed, watching
- Reported: 2026-12-17 (owner)
- Where: `dashboard/apps/web/src/lib/chat/meetings.ts`, `dashboard/apps/web/src/lib/use-restart-recovery.ts`, `dashboard/apps/web/src/lib/reload-when-safe.ts`, `dashboard/apps/web/src/app/(app)/chat/use-sfu-call.ts`, `dashboard/apps/web/src/app/(app)/chat/call-seat.ts`, `dashboard/apps/web/src/components/device-accounts.tsx`

## Seen

Updating Polaris from Settings took everybody out of an ongoing call. Afterwards
the account switcher showed nothing until the page was reloaded by hand.

## Cause

Proven from the code (the exact trigger of that night is not observable):

- The error boundary's restart recovery (`useRestartRecovery`) reloaded the page
  as soon as the server answered again, without asking `safeToReload()`. A tab in
  a call holds its reload, and this path ignored the hold. A reload leaves the
  media room.
- A seat was closed after 30 s of silence (`PARTICIPANT_TTL_MS`), and the
  post-boot grace was the same 30 s. A dashboard away for longer than that (a
  roll-over, or the event loop blocked for about 20 s by the failing backup of
  that night, with beats every 10 s queued behind it) let the first roster read
  close the seats. The client then read `gone` from the roster and ended the
  call, although the tab was still on the media server.
- The call's event stream is an `EventSource`, which gives up for good on a
  non-stream answer such as the edge's 502 during the roll-over. A tab with a
  dead stream never heard the roster move.
- The session proof's "ask again" reload (`SessionRiskKeeper`) also ignored holds.
- The account switcher called server actions. After an update the old page's
  action ids no longer exist, so the list failed, and Try again asked for the
  same dead id every time. A call that hangs on the dying container showed the
  skeleton for good.

Not changed, and why: the media server is recreated only when a release changes
its definition (`roll_service`, `SINGLE_INSTANCE_SERVICES` in `scripts/update.sh`);
otherwise it is left running. Join, heartbeat, ticket, roster and claim already
go through routes.

## Changed

- Every automatic reload asks first: `reloadWhenSafe` (waits while a call or
  unsaved work holds, reloads by itself when released), used by the restart
  recovery, the stale-build recovery and the end of an update in Settings; the
  session proof reload checks `safeToReload`.
- When a call that held the update back ends, the update card is shown; the
  reload happens once the page is out of sight, never in front of the reader.
- Seats are closed after 120 s of silence (`SWEEP_AFTER_MS`), and a new process
  waits as long before sweeping. The 30 s window now only hides a quiet seat.
- A seat found `gone` while the tab is carrying the call is taken back before
  the call is let go of. Only the server's refusal (410) ends the call: no answer,
  a 502, or the 503 the seat route gives while the call server or the database is
  away leaves it to the next heartbeat. Somebody who hangs up while the seat is
  being asked for has it given back.
- The stream is reopened with a backoff when the browser gives up on it, until the
  call is over; a heartbeat gives up after 15 s so it cannot pile up.
- The account switcher uses `/api/account/device-accounts/[op]` through
  `lib/device-account-requests.ts`, with a 15 s timeout, so Try again works on a
  stale page and a failed refresh keeps the list it had. Signing out of the active
  account goes the same way.

## Tests

`test/lib/reload-when-safe.test.ts`, `test/chat/call-rides-out-update.test.ts`,
`test/chat/call-hook-rides-out-update.test.tsx`,
`test/account/device-accounts-stable-route.test.ts`, and the sweep window in
`test/chat/call-restart-grace.test.ts`.

## Not covered

The router's own full page load: a `router.refresh()` answered by the new build
(or dropped by the old container) still replaced the page during a call. Found
and fixed in [BUG-0426](BUG-0426-update-reloaded-every-call-through-router-refresh.md).

Presses made during a call that are still server actions (moderation, polls,
soundboard) fail with the update message on a stale page; they are not what ends
a call.
