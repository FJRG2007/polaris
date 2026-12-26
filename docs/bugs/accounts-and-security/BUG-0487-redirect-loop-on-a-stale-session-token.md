# BUG-0487: A stale session token sent the browser round in a redirect loop

- Area: Sessions
- Status: Fixed, watching
- Reported: 2026-12-26, by the owner, for a member (Arnau): ERR_TOO_MANY_REDIRECTS; "whatever the excuse, there can never be a redirect loop"
- Where: `dashboard/apps/web/src/lib/session-guard.ts`, `dashboard/apps/web/src/app/oauth/login/page.tsx`, `dashboard/apps/web/src/lib/redirect-loop.ts`, `dashboard/apps/web/src/lib/session-risk/engine.ts`

## What happened

A browser holding an outdated rotating session token bounced between the app and
the sign-in page until it gave up. The same member's phone also showed "Elevated
risk" for no reason.

## Cause (confirmed in code)

- The session guard refused a stale token with `/oauth/login` and left the session
  alive; the sign-in page trusted `resolveSession()` alone and sent the browser
  back. Any screen that sent a gated session to the sign-in page with its own
  address could loop the same way.
- `rotor-missing` fired for requests already in flight when the first token was
  issued, and `network-jump` fired on any address change, so a phone moving
  between networks looked risky.

## Fix

The sign-in page asks the guard: refused -> the form renders; held at a gate ->
that gate. It redirects to itself once with the browser's current cookies before
ending a stale session, so a page load caught across a rotation stays signed in.
A loop breaker in the middleware counts page loads that rendered nothing and
answers a plain page with "Sign in again" and "Try again" instead of another
redirect. `rotor-missing` is retired; moves within one network or operator no
longer count as a jump; idle sessions are rescored hourly. Shipped in #1939.

## Tests

`test/auth/sign-in-redirects.test.ts` checks every file that names `/oauth/login`
against every answer of the guard.

## Not verified

Not seen on the member's devices.

## If it happens again

The loop breaker's page names the address it stopped on. Start there: whatever
sent the browser to it without rendering is the second half of the loop.
