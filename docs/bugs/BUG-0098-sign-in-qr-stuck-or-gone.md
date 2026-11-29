# BUG-0098: The sign-in QR never loads, or loads, runs out and never comes back

- Area: Sign-in (QR)
- Status: Fixed, watching
- Reported: 2026-11-29

## Seen

On the sign-in screen the QR beside the password form stayed a grey skeleton,
or showed a code that later went away and was not replaced.

## Cause

All in `dashboard/apps/web/src/app/oauth/login/qr-panel.tsx` (lines as of
`b3482de17a`):

- `open()` (line 77-84) set `opening.current = true` and awaited
  `startQrSignIn` with no `try`. One failed request - a weak signal, a laptop
  waking, a stall on the relay path - threw, left `opening` set and the state
  on `loading`, so the skeleton stayed and no later call could open a code.
- A code that ran out (line 120) parked on "This code has expired" behind a
  button; nothing renewed it.
- Polls ran on `setInterval` (line 112). A poll that threw was an unhandled
  rejection, so a screen whose polls failed kept showing a code the server had
  already thrown away, and on a slow link the interval fired new polls before
  the last one answered.
- A tab open across an update calls server action ids that no longer exist.
  The live web log on 2026-11-29 shows `Failed to find Server Action` three
  times in 48 h; on this screen that failure was retried forever.

## Changed

- Every open and poll is caught. A failure says "Reconnecting...", is retried
  with a growing pause (2 s up to 30 s, `qr-schedule.ts`), and at once when the
  browser reports it is back online or the tab comes back into view.
- Polls run one after another; the next is scheduled when the last answered.
- A code is replaced by itself when the server says it ran out, and 15 s before
  its end as a fallback when no poll gets through. The old code stays on
  screen, dimmed, until the next one arrives. A tab in the background parks on
  "expired" and renews when it is looked at again, so it writes no rows for
  nobody.
- The server sends the code's lifetime (`lifetimeMs`, measured on the server)
  so a wrong clock on the device does not move the renewal.
- A replaced build reloads the page to the new one, once (`reloadForNewBuild`),
  only while nothing has been typed into it.

## Not changed

Opening a code is limited to 30 per address per 10 minutes. Every computer on
the operator's LAN that reaches Polaris through its public name arrives from
the router's address, so they share that limit; with renewal every ~105 s
about five visible sign-in tabs on the LAN fit in it.

## Test

`dashboard/apps/web/test/auth/qr-sign-in-panel.test.tsx`: a failed open is
retried, an expired code is replaced, a code is renewed when no poll gets
through, no two polls are in flight, a hidden tab parks and renews on view.
All five fail against the previous panel.
