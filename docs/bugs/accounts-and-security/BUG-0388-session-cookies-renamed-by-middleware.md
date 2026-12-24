# BUG-0388: Session rotor and DBSC cookie read as missing on every screen

- Area: Auth; Session risk
- Status: Fixed, watching
- Reported: 2026-12-13 (owner)
- Where: `dashboard/apps/web/src/middleware.ts` (`forwardedCookies`),
  `dashboard/packages/core/src/host-cookies.ts` (`HELD_AS_SENT`),
  `dashboard/apps/web/src/lib/session-risk/engine.ts` (`deviceKeyLost`)

## Seen

Right after the second step passed, and right after a browser registered
DBSC, the next screen asked for the second step again, in the browser and in
the desktop app. The audit showed `account.session.reconfirm` with
`via: rotor, presented: no-rotor` about once a minute on one session.

## Cause

Over HTTPS the browser holds the rotor as `__Host-polaris.session_rotor` and
the DBSC cookie as `__Host-polaris.dbsc`. The middleware hands every screen,
server action and redirect its Polaris cookies under their stems, so the
server saw `polaris.session_rotor`. `requestRotor` and `requestDbscCookie`
read through `heldOwnCookie`, which over HTTPS believes the `__Host-` name
alone (any other name a sibling host can plant), so on every screen the rotor
was missing. The API is not matched by the middleware, so an API call saw the
real cookie and moved `rotorSeen` forward; the next screen then found a
session that had shown its rotor and stopped sending it, and asked again.
After the step, the proof call handed out a generation, an API call saw it,
and the next screen asked again. The browser's mark already had the same
exception for the same reason; the session risk cookies were not given it.

DBSC had the same fault on a slower clock: a DBSC session read as "missing"
on every screen and was asked again once `PROOF_OVERDUE_MS` ran out.

A rotor loss also reset `rotorIssued` to 0. The mac binds a generation to the
session, not to an epoch, so generations handed out before the loss became
valid again as the count climbed back.

## Changed

- `@polaris/core/host-cookies`: `HELD_AS_SENT` lists the stems the server
  believes only under their prefixed name (browser mark, rotor, DBSC). The
  web app's cookie names come from there.
- Middleware: those cookies are handed on exactly as the browser sent them
  (`forwardedCookies`, which replaces `withBrowserMark`); everything else is
  still stemmed. A planted plain-named rotor is still ignored by
  `heldOwnCookie`.
- `deviceKeyLost` for the rotor only stamps `rotorLostAt` (new column,
  additive migration `20290307000000_session_risk_rotor_lost`): `rotorIssued`,
  `rotorSeen` and `rotorSeenAt` never go down, so a generation older than the
  newest one seen still reads as reuse. The previous generation keeps the
  rotation's grace, counted from the rotation or the loss, whichever came
  last, so a tab's request in flight across a loss is never ended; outside
  that grace it is reuse. A rotor-less request unbinds again only once a new
  generation has been seen (which clears `rotorLostAt`).
- Existing rows need no backfill: `rotorLostAt` starts null, which is "no
  loss noted"; sessions reset by the old code start again from the next
  proof call.

## Verified

- Vitest: `apps/web/test/auth/host-cookie-middleware.test.ts` (rotor and DBSC
  forwarded with their prefix to screens and server actions, a planted rotor
  ignored, plain HTTP unchanged) and
  `apps/web/test/auth/session-risk/rotor-across-navigations.test.ts` (one
  browser across API calls, screens, a server action, a redirect, a DBSC
  registration, rotor generations and the proof and DBSC deadlines, with no
  re-ask, no revocation and the rotor only moving forward; a request still
  carrying the previous generation within the grace; a copied cookie with no
  rotor only unbound, and its older generation still ended as reuse
  after the loss; two tabs across a loss, the previous generation passing
  within the grace with no re-ask and ended as reuse long after). The flow
  test fails on the old middleware.
- Not exercised against a running deployment or in the desktop app.

## If it happens again

Look for `account.session.reconfirm` with `presented: no-rotor` or
`no-cookie`. A new cookie read through `heldOwnCookie` goes on `HELD_AS_SENT`,
or the middleware strips its prefix before the server reads it.
