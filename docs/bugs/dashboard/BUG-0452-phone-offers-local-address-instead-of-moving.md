# BUG-0452: The phone offered the local address instead of going to it

- Area: Connection
- Status: Fixed, watching
- Reported: 2026-12-24 (owner)
- Where: `dashboard/apps/web/public/offline.html`,
  `dashboard/apps/web/public/sw.js`,
  `dashboard/apps/web/src/lib/address-failover.ts`

## Seen

- From a phone, Polaris "was not reachable" and the page showed "Open on your
  network" for the reader to press.
- The server saw no outage: web, edge and database had not restarted in 24 h,
  the connectivity monitor recorded none in that time, and the public address
  answered. So the failure was on the phone's own path.

## Cause

- Both the offline page and the connection banner moved by themselves only with
  a sign-in ticket in `sessionStorage`. A phone that restores or relaunches the
  tab has lost it, which left only the link. That the ticket was gone on the
  owner's phone is inferred from the code, not observed.
- The service worker drew the offline page after a single failed navigation, so
  a radio blip was enough to show it.

## Changed

- A proven address is gone to by itself. With a ticket the reader arrives signed
  in; without one it is a plain visit to the same page. Unchanged: never during
  an update, never in the desktop app, never over unsaved work, and only after
  the domain stayed silent (2 failures, 5 s).
- An address on its own certificate stays a link, and the page says why.
- A navigation that finds no network is asked once more after 1.2 s.
- Tickets stay in `sessionStorage`: they are bearer credentials, and keeping
  them on disk for scripts to read is not worth what the plain visit already
  gives.

## Verified

Tests run the real `offline.html` and `sw.js` with signed challenges and a
stubbed network. Not run on a real phone.

## If it happens again

Note whether the page offered a link or moved, which address it named, and
whether that address asked for a sign-in.
